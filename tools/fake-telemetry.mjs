#!/usr/bin/env node
/**
 * Zero-dependency fake telemetry feeder for ORB local development.
 *
 * 1. Signs in each simulated pilot via POST /api/dev/login (createRelayToken: true)
 * 2. Opens a bidirectional HTTP/2 gRPC stream to /orb.relay.v1.RelayService/StreamRelay
 * 3. Streams live PositionUpdate, StatusUpdate, DiscreteEvent, and FleetComms packets
 *    covering healthy, landed, CrimeStat, QT-spooled, injured, critical, and threat states.
 *
 * Usage:
 *   node tools/fake-telemetry.mjs
 *   ORB_HTTP_URL=http://localhost:8080 ORB_GRPC_URL=https://localhost:5001 node tools/fake-telemetry.mjs
 */

import http2 from 'node:http2';

const HTTP_URL = (process.env.ORB_HTTP_URL ?? 'http://localhost:8080').replace(/\/+$/, '');
const GRPC_URL = (process.env.ORB_GRPC_URL ?? 'https://localhost:5001').replace(/\/+$/, '');
const TICK_MS = Number(process.env.ORB_TICK_MS ?? 1000);

// ---------------------------------------------------------------------------
// Minimal Protobuf wire encoder (proto3)
// ---------------------------------------------------------------------------

function varint(value) {
  let n = BigInt(value);
  if (n < 0n) n = BigInt.asUintN(64, n);
  const bytes = [];
  while (n >= 0x80n) {
    bytes.push(Number((n & 0x7fn) | 0x80n));
    n >>= 7n;
  }
  bytes.push(Number(n));
  return Buffer.from(bytes);
}

function tag(fieldNumber, wireType) {
  return varint((fieldNumber << 3) | wireType);
}

function fVarint(field, value) {
  if (!value) return Buffer.alloc(0);
  return Buffer.concat([tag(field, 0), varint(value)]);
}

function fBool(field, value) {
  if (!value) return Buffer.alloc(0);
  return Buffer.concat([tag(field, 0), Buffer.from([1])]);
}

function fFloat(field, value) {
  if (!value || Number.isNaN(value)) return Buffer.alloc(0);
  const buf = Buffer.alloc(4);
  buf.writeFloatLE(value, 0);
  return Buffer.concat([tag(field, 5), buf]);
}

function fDouble(field, value) {
  if (!value || Number.isNaN(value)) return Buffer.alloc(0);
  const buf = Buffer.alloc(8);
  buf.writeDoubleLE(value, 0);
  return Buffer.concat([tag(field, 1), buf]);
}

function fBytes(field, buf) {
  if (!buf || buf.length === 0) return Buffer.alloc(0);
  return Buffer.concat([tag(field, 2), varint(buf.length), buf]);
}

function fString(field, str) {
  if (!str) return Buffer.alloc(0);
  return fBytes(field, Buffer.from(str, 'utf8'));
}

function fMsg(field, ...parts) {
  const body = Buffer.concat(parts);
  if (body.length === 0) return Buffer.alloc(0);
  return fBytes(field, body);
}

function grpcFrame(payload) {
  const frame = Buffer.alloc(5 + payload.length);
  frame[0] = 0; // uncompressed
  frame.writeUInt32BE(payload.length, 1);
  payload.copy(frame, 5);
  return frame;
}

// ---------------------------------------------------------------------------
// Enum values matching proto/orb/relay/v1/relay.proto
// ---------------------------------------------------------------------------

const AlertKind = {
  HELP: 1,
  SOS: 2,
  ACK: 3,
  COMMS: 4,
  CONTRACT: 5,
};

const EventKind = {
  ACTOR_DOWNED: 3,
  ENTER_SEAT: 5,
  CRIMESTAT_CHANGED: 8,
  CONTRACT_UPDATED: 9,
};

const Ammo = { FULL: 1, MEDIUM: 2, LOW: 3, BINGO: 4, EMPTY: 5 };
const Ann = {
  NOMINAL: 1,
  OFF: 2,
  MINOR_FLASHING: 3,
  MINOR_ON: 4,
  MAJOR_FLASHING: 5,
  MAJOR_ON: 6,
};
const Inj = { NONE: 0, T3: 1, T2: 2, T1: 3 };

// ---------------------------------------------------------------------------
// Message encoders
// ---------------------------------------------------------------------------

function encodePosition(p) {
  return Buffer.concat([
    fString(1, p.callsign),
    p.coords
      ? fMsg(2, fDouble(1, p.coords.x), fDouble(2, p.coords.y), fDouble(3, p.coords.z))
      : Buffer.alloc(0),
    fString(3, p.referenceFrame),
    p.aim
      ? fMsg(
          4,
          fFloat(1, p.aim.x ?? 0),
          fFloat(2, p.aim.y ?? 1),
          fFloat(3, p.aim.z ?? 0),
          fFloat(4, p.aim.heading),
          fFloat(5, p.aim.pitch),
          fFloat(6, p.aim.roll),
        )
      : Buffer.alloc(0),
    fFloat(5, p.altitude),
    fFloat(6, p.radarAltitude),
    fFloat(7, p.speed),
    fBool(8, p.isLanded),
  ]);
}

function encodeMapEntry(field, key, value) {
  return fMsg(field, fString(1, key), fString(2, value));
}

function encodeStatus(s) {
  const shieldFaces = (s.shipHealth?.shieldFaces ?? []).map((v) => fFloat(4, v));
  const extraEntries = Object.entries(s.extra ?? {}).map(([k, v]) => encodeMapEntry(30, k, v));

  return Buffer.concat([
    fString(1, s.callsign),
    fString(2, s.shipName),
    fString(3, s.shipClass),
    fString(4, s.masterMode),
    fBool(5, s.qdrvSpooled),
    fString(6, s.locomotion),
    fString(7, s.crewRole),
    fVarint(8, s.crimeStat),
    fString(9, s.location),
    fVarint(10, s.uecBalance),
    s.actorHealth
      ? fMsg(
          11,
          fFloat(1, s.actorHealth.health),
          fFloat(2, s.actorHealth.oxygen),
          fVarint(3, s.actorHealth.head ?? Inj.NONE),
          fVarint(4, s.actorHealth.torso ?? Inj.NONE),
          fVarint(5, s.actorHealth.leftArm ?? Inj.NONE),
          fVarint(6, s.actorHealth.rightArm ?? Inj.NONE),
          fVarint(7, s.actorHealth.leftLeg ?? Inj.NONE),
          fVarint(8, s.actorHealth.rightLeg ?? Inj.NONE),
        )
      : Buffer.alloc(0),
    s.shipHealth
      ? fMsg(
          12,
          fFloat(1, s.shipHealth.hull),
          fFloat(2, s.shipHealth.armor),
          fFloat(3, s.shipHealth.shieldLevel),
          ...shieldFaces,
        )
      : Buffer.alloc(0),
    s.annunciators
      ? fMsg(
          13,
          fBool(1, s.annunciators.radarLock),
          fBool(2, s.annunciators.missileLock),
          fBool(3, s.annunciators.missileIncoming),
          fVarint(4, s.annunciators.pwr ?? Ann.NOMINAL),
          fVarint(5, s.annunciators.wpn ?? Ann.NOMINAL),
          fVarint(6, s.annunciators.thr ?? Ann.NOMINAL),
          fVarint(7, s.annunciators.shld ?? Ann.NOMINAL),
          fVarint(8, s.annunciators.cool ?? Ann.NOMINAL),
          fVarint(9, s.annunciators.qdrv ?? Ann.NOMINAL),
          fVarint(10, s.annunciators.radr ?? Ann.NOMINAL),
          fVarint(11, s.annunciators.prox ?? Ann.NOMINAL),
          fVarint(12, s.annunciators.hit ?? Ann.NOMINAL),
          fVarint(13, s.annunciators.misl ?? Ann.NOMINAL),
        )
      : Buffer.alloc(0),
    s.ammo
      ? fMsg(
          14,
          fVarint(1, s.ammo.overall),
          fVarint(2, s.ammo.guns),
          fVarint(3, s.ammo.missiles),
          fVarint(4, s.ammo.torpedoes),
          fVarint(5, s.ammo.bombs),
          fVarint(6, s.ammo.decoyCount),
          fVarint(7, s.ammo.noiseCount),
        )
      : Buffer.alloc(0),
    s.fuel
      ? fMsg(15, fFloat(1, s.fuel.hydrogen), fFloat(2, s.fuel.quantum), fFloat(3, s.fuel.boostReserves))
      : Buffer.alloc(0),
    ...extraEntries,
  ]);
}

function encodeClientPacket(payloadField, payloadBuf) {
  return Buffer.concat([fVarint(1, Date.now()), fBytes(payloadField, payloadBuf)]);
}

// ---------------------------------------------------------------------------
// Simulated Fleet Roster (covers every dashboard & inspector state)
// ---------------------------------------------------------------------------

const FLEET = [
  {
    callsign: 'Valkyrie-1',
    shipName: 'Aegis Gladius',
    shipClass: 'Light Fighter',
    masterMode: 'SCM',
    qdrvSpooled: false,
    locomotion: 'Seated',
    crewRole: 'Pilot',
    crimeStat: 0,
    location: 'Yela Asteroid Belt',
    referenceFrame: 'Yela',
    uecBalance: 642_500,
    baseCoords: { x: 18420, y: -9210, z: 4120 },
    speed: 312,
    altitude: 2450,
    radarAltitude: 680,
    heading: 214,
    pitch: -8,
    roll: 24,
    isLanded: false,
    actorHealth: { health: 74, oxygen: 96, rightArm: Inj.T2 },
    shipHealth: { hull: 68, armor: 72, shieldLevel: 38, shieldFaces: [22, 64, 18, 48] },
    annunciators: {
      radarLock: true,
      missileLock: true,
      missileIncoming: true,
      shld: Ann.MAJOR_FLASHING,
      hit: Ann.MAJOR_ON,
      misl: Ann.MAJOR_FLASHING,
    },
    ammo: { overall: Ammo.LOW, guns: Ammo.MEDIUM, missiles: Ammo.LOW, torpedoes: Ammo.EMPTY, bombs: Ammo.EMPTY, decoyCount: 4, noiseCount: 2 },
    fuel: { hydrogen: 61, quantum: 48, boostReserves: 72 },
    extra: { Contract: 'VHRT Group Warrant', Wing: 'Alpha Lead' },
    alert: { kind: AlertKind.SOS, message: 'Taking heavy missile fire near Yela belt — need backup!' },
    event: { kind: EventKind.CONTRACT_UPDATED, detail: 'Objective 2/3 active at Yela' },
  },
  {
    callsign: 'Sovereign-3',
    shipName: 'Aegis_Redeemer_448912',
    shipClass: 'Gunship',
    masterMode: 'SCM',
    qdrvSpooled: false,
    locomotion: 'Seated',
    crewRole: 'Pilot',
    crimeStat: 0,
    location: 'Aberdeen · HDMS-Norgaard',
    referenceFrame: 'Aberdeen',
    uecBalance: 1_280_000,
    baseCoords: { x: -4510, y: 12340, z: 890 },
    speed: 88,
    altitude: 195,
    radarAltitude: 42,
    heading: 82,
    pitch: 4,
    roll: -12,
    isLanded: false,
    actorHealth: { health: 28, oxygen: 54, head: Inj.T3, torso: Inj.T1, leftLeg: Inj.T2 },
    shipHealth: { hull: 31, armor: 29, shieldLevel: 19, shieldFaces: [12, 34, 8, 22] },
    annunciators: {
      radarLock: true,
      prox: Ann.MINOR_FLASHING,
      hit: Ann.MAJOR_ON,
      thr: Ann.MINOR_ON,
      shld: Ann.MAJOR_ON,
    },
    ammo: { overall: Ammo.BINGO, guns: Ammo.BINGO, missiles: Ammo.EMPTY, torpedoes: Ammo.EMPTY, bombs: Ammo.EMPTY, decoyCount: 1, noiseCount: 0 },
    fuel: { hydrogen: 24, quantum: 15, boostReserves: 18 },
    extra: { Wing: 'Bravo', Priority: 'MEDEVAC' },
    alert: { kind: AlertKind.HELP, message: 'Hull below 35%, requesting extraction from Aberdeen.' },
    event: { kind: EventKind.ACTOR_DOWNED, detail: 'Gunner incapacitated on deck B' },
  },
  {
    callsign: 'Nova-2',
    shipName: 'Aegis_Redeemer_448912',
    shipClass: 'Gunship',
    masterMode: 'SCM',
    qdrvSpooled: false,
    locomotion: 'Seated',
    crewRole: 'Gunner',
    crimeStat: 0,
    location: 'Aberdeen · HDMS-Norgaard',
    referenceFrame: 'Aberdeen',
    uecBalance: 380_000,
    baseCoords: { x: -4510, y: 12340, z: 890 },
    speed: 88,
    altitude: 195,
    radarAltitude: 42,
    heading: 82,
    pitch: 4,
    roll: -12,
    isLanded: false,
    actorHealth: { health: 86, oxygen: 94, rightArm: Inj.T3 },
    shipHealth: { hull: 31, armor: 29, shieldLevel: 19, shieldFaces: [12, 34, 8, 22] },
    annunciators: {
      radarLock: true,
      prox: Ann.MINOR_FLASHING,
      hit: Ann.MAJOR_ON,
      thr: Ann.MINOR_ON,
      shld: Ann.MAJOR_ON,
    },
    ammo: { overall: Ammo.LOW, guns: Ammo.LOW, missiles: Ammo.EMPTY, torpedoes: Ammo.EMPTY, bombs: Ammo.EMPTY, decoyCount: 1, noiseCount: 0 },
    fuel: { hydrogen: 24, quantum: 15, boostReserves: 18 },
    extra: { Turret: 'Top S5' },
  },
  {
    callsign: 'Spectre-4',
    shipName: 'Anvil Arrow',
    shipClass: 'Interceptor',
    masterMode: 'NAV',
    qdrvSpooled: true,
    locomotion: 'Seated',
    crewRole: 'Pilot',
    crimeStat: 4,
    location: 'Grim HEX Sector',
    referenceFrame: 'Yela',
    uecBalance: 92_300,
    baseCoords: { x: -12080, y: -4400, z: 6220 },
    speed: 960,
    altitude: 14200,
    radarAltitude: 0,
    heading: 318,
    pitch: 12,
    roll: -6,
    isLanded: false,
    actorHealth: { health: 89, oxygen: 99, leftLeg: Inj.T3 },
    shipHealth: { hull: 84, armor: 88, shieldLevel: 76, shieldFaces: [80, 74, 72, 78] },
    annunciators: { radarLock: true, qdrv: Ann.MINOR_ON },
    ammo: { overall: Ammo.MEDIUM, guns: Ammo.HIGH ?? Ammo.FULL, missiles: Ammo.MEDIUM, torpedoes: Ammo.EMPTY, bombs: Ammo.EMPTY, decoyCount: 12, noiseCount: 4 },
    fuel: { hydrogen: 39, quantum: 68, boostReserves: 91 },
    extra: { Bounty: '45,000 aUEC', Target: 'SPK' },
    event: { kind: EventKind.CRIMESTAT_CHANGED, detail: 'CrimeStat escalated to CS4' },
  },
  {
    callsign: 'Nomad-7',
    shipName: 'Drake Cutlass Black',
    shipClass: 'Multi-Role',
    masterMode: 'SCM',
    qdrvSpooled: false,
    locomotion: 'Seated',
    crewRole: 'Pilot',
    crimeStat: 0,
    location: 'Daymar · Shubin SCD-1',
    referenceFrame: 'Daymar',
    uecBalance: 425_000,
    baseCoords: { x: 6420, y: 3100, z: 1250 },
    speed: 224,
    altitude: 1620,
    radarAltitude: 410,
    heading: 142,
    pitch: 2,
    roll: 3,
    isLanded: false,
    actorHealth: { health: 100, oxygen: 99 },
    shipHealth: { hull: 97, armor: 95, shieldLevel: 92, shieldFaces: [94, 89, 93, 91] },
    annunciators: {},
    ammo: { overall: Ammo.FULL, guns: Ammo.FULL, missiles: Ammo.FULL, torpedoes: Ammo.EMPTY, bombs: Ammo.EMPTY, decoyCount: 24, noiseCount: 5 },
    fuel: { hydrogen: 84, quantum: 77, boostReserves: 100 },
    extra: { Contract: 'Escort Convoy', Wing: 'Alpha-2' },
  },
  {
    callsign: 'Mantis-9',
    shipName: 'RSI Mantis',
    shipClass: 'Interdiction',
    masterMode: 'NAV',
    qdrvSpooled: true,
    locomotion: 'Seated',
    crewRole: 'Pilot',
    crimeStat: 0,
    location: 'MicroTech · OM-1',
    referenceFrame: 'microTech',
    uecBalance: 810_400,
    baseCoords: { x: 31000, y: 18500, z: -2200 },
    speed: 1120,
    altitude: 42000,
    radarAltitude: 0,
    heading: 48,
    pitch: 0,
    roll: 0,
    isLanded: false,
    actorHealth: { health: 100, oxygen: 100 },
    shipHealth: { hull: 100, armor: 100, shieldLevel: 98, shieldFaces: [100, 96, 98, 98] },
    annunciators: { qdrv: Ann.MINOR_ON },
    ammo: { overall: Ammo.FULL, guns: Ammo.FULL, missiles: Ammo.FULL, torpedoes: Ammo.EMPTY, bombs: Ammo.EMPTY, decoyCount: 16, noiseCount: 4 },
    fuel: { hydrogen: 78, quantum: 22, boostReserves: 85 },
    extra: { Snare: 'Standby', ETA: '01:42' },
  },
  {
    callsign: 'Echo-5',
    shipName: 'Anvil C8R Pisces Rescue',
    shipClass: 'Medical',
    masterMode: 'NAV',
    qdrvSpooled: true,
    locomotion: 'Seated',
    crewRole: 'Medic',
    crimeStat: 0,
    location: 'Seraphim Station',
    referenceFrame: 'Crusader',
    uecBalance: 315_900,
    baseCoords: { x: 9200, y: -14800, z: 3300 },
    speed: 740,
    altitude: 8900,
    radarAltitude: 0,
    heading: 265,
    pitch: -3,
    roll: 0,
    isLanded: false,
    actorHealth: { health: 100, oxygen: 100 },
    shipHealth: { hull: 100, armor: 100, shieldLevel: 100, shieldFaces: [100, 100, 100, 100] },
    annunciators: {},
    ammo: { overall: Ammo.FULL, guns: Ammo.FULL, missiles: Ammo.EMPTY, torpedoes: Ammo.EMPTY, bombs: Ammo.EMPTY, decoyCount: 8, noiseCount: 2 },
    fuel: { hydrogen: 94, quantum: 91, boostReserves: 100 },
    extra: { MedBed: 'Ready', Assignment: 'QRF Medevac' },
    alert: { kind: AlertKind.COMMS, message: 'Echo-5 en route to Valkyrie-1 and Sovereign-3, ETA 2 min.' },
  },
  {
    callsign: 'Titan-2',
    shipName: 'RSI Constellation Taurus',
    shipClass: 'Freight',
    masterMode: 'SCM',
    qdrvSpooled: false,
    locomotion: 'OnFoot',
    crewRole: 'Pilot',
    crimeStat: 0,
    location: 'Lorville · Teasa Spaceport',
    referenceFrame: 'Hurston',
    uecBalance: 4_850_000,
    baseCoords: { x: 240, y: -880, z: 12 },
    speed: 0,
    altitude: 14,
    radarAltitude: 0,
    heading: 180,
    pitch: 0,
    roll: 0,
    isLanded: true,
    actorHealth: { health: 100, oxygen: 100 },
    shipHealth: { hull: 94, armor: 96, shieldLevel: 100, shieldFaces: [100, 100, 100, 100] },
    annunciators: {},
    ammo: { overall: Ammo.MEDIUM, guns: Ammo.FULL, missiles: Ammo.MEDIUM, torpedoes: Ammo.EMPTY, bombs: Ammo.EMPTY, decoyCount: 20, noiseCount: 4 },
    fuel: { hydrogen: 98, quantum: 88, boostReserves: 100 },
    extra: { Cargo: '174 SCU Gold', Hangar: 'Pad 04' },
    alert: { kind: AlertKind.CONTRACT, message: 'Bulk gold haul docked at Teasa — ready for payout split.' },
  },
  {
    callsign: 'Kestrel-6',
    shipName: 'Crusader C2 Hercules',
    shipClass: 'Heavy Transport',
    masterMode: 'SCM',
    qdrvSpooled: false,
    locomotion: 'Seated',
    crewRole: 'Pilot',
    crimeStat: 1,
    location: 'Area18 · Riker Memorial',
    referenceFrame: 'ArcCorp',
    uecBalance: 2_190_500,
    baseCoords: { x: -120, y: 450, z: 8 },
    speed: 0,
    altitude: 22,
    radarAltitude: 0,
    heading: 90,
    pitch: 0,
    roll: 0,
    isLanded: true,
    actorHealth: { health: 96, oxygen: 100 },
    shipHealth: { hull: 91, armor: 93, shieldLevel: 85, shieldFaces: [88, 82, 84, 86] },
    annunciators: {},
    ammo: { overall: Ammo.FULL, guns: Ammo.FULL, missiles: Ammo.FULL, torpedoes: Ammo.EMPTY, bombs: Ammo.EMPTY, decoyCount: 30, noiseCount: 6 },
    fuel: { hydrogen: 92, quantum: 74, boostReserves: 100 },
    extra: { Cargo: 'Ballista + Nova', Status: 'Refueling' },
    event: { kind: EventKind.ENTER_SEAT, detail: 'Pilot seated at Riker Pad 02' },
  },
  // On-foot & EVA operators (no VehicleFrame, no annunciators — ActorFrame data only)
  {
    callsign: 'Vanguard-2',
    shipName: '',
    shipClass: '',
    masterMode: '',
    qdrvSpooled: false,
    locomotion: 'OnFoot',
    crewRole: '',
    crimeStat: 0,
    location: 'Hurston · Bunker HDMS-Edmond',
    referenceFrame: 'Hurston',
    uecBalance: 248_000,
    baseCoords: { x: 1120, y: -340, z: -18 },
    speed: 0,
    altitude: 0,
    radarAltitude: 0,
    heading: 128,
    pitch: 0,
    roll: 0,
    isLanded: true,
    actorHealth: { health: 64, oxygen: 82, rightArm: Inj.T3, leftLeg: Inj.T2 },
    shipHealth: null,
    annunciators: null,
    ammo: null,
    fuel: null,
    extra: {
      HeartRate: '118 bpm',
      BodyTemp: '37.4 °C',
      Breathable: 'Yes',
      Gravity: '1.0 G',
    },
    alert: { kind: AlertKind.COMMS, message: 'Vanguard-2 breached sub-level 2 — two hostiles neutralized.' },
  },
  {
    callsign: 'Ghost-8',
    shipName: '',
    shipClass: '',
    masterMode: '',
    qdrvSpooled: false,
    locomotion: 'EVA',
    crewRole: '',
    crimeStat: 0,
    location: 'Yela Debris Field',
    referenceFrame: 'Yela',
    uecBalance: 164_200,
    baseCoords: { x: 18510, y: -9040, z: 4160 },
    speed: 0,
    altitude: 2480,
    radarAltitude: 0,
    heading: 310,
    pitch: 8,
    roll: -14,
    isLanded: false,
    actorHealth: { health: 91, oxygen: 38 },
    shipHealth: null,
    annunciators: null,
    ammo: null,
    fuel: null,
    extra: {
      HeartRate: '94 bpm',
      ExtTemp: '-186 °C',
      Breathable: 'No (Vacuum)',
      Gravity: '0.0 G',
    },
  },
  {
    callsign: 'Apex-4',
    shipName: '',
    shipClass: '',
    masterMode: '',
    qdrvSpooled: false,
    locomotion: 'OnFoot',
    crewRole: '',
    crimeStat: 2,
    location: 'Grim HEX · Concourse',
    referenceFrame: 'Yela',
    uecBalance: 512_900,
    baseCoords: { x: -12010, y: -4380, z: 6200 },
    speed: 0,
    altitude: 0,
    radarAltitude: 0,
    heading: 45,
    pitch: 0,
    roll: 0,
    isLanded: true,
    actorHealth: { health: 100, oxygen: 100 },
    shipHealth: null,
    annunciators: null,
    ammo: null,
    fuel: null,
    extra: {
      HeartRate: '72 bpm',
      BodyTemp: '36.8 °C',
      Breathable: 'Yes',
      Gravity: '1.0 G',
    },
  },
];

// ---------------------------------------------------------------------------
// Login + gRPC stream management
// ---------------------------------------------------------------------------

async function getDevToken(callsign) {
  const res = await fetch(`${HTTP_URL}/api/dev/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ callsign, asAdmin: false, createRelayToken: true }),
  });
  if (!res.ok) {
    throw new Error(`Dev login failed for ${callsign}: ${res.status} ${await res.text()}`);
  }
  const data = await res.json();
  const rawToken = data?.relayToken?.rawToken;
  if (!rawToken) {
    throw new Error(`No relayToken returned for ${callsign}`);
  }
  return rawToken;
}

function openPilotStream(pilot, token) {
  const client = http2.connect(GRPC_URL, {
    rejectUnauthorized: false, // allow local dev HTTPS cert
  });

  client.on('error', (err) => {
    console.error(`[${pilot.callsign}] HTTP/2 error:`, err.message);
  });

  const req = client.request({
    ':method': 'POST',
    ':path': '/orb.relay.v1.RelayService/StreamRelay',
    'content-type': 'application/grpc',
    te: 'trailers',
    authorization: `Bearer ${token}`,
  });

  req.on('error', (err) => {
    console.error(`[${pilot.callsign}] stream error:`, err.message);
  });

  // Drain inbound ServerPackets so flow control never stalls
  req.on('data', () => {});

  const send = (field, body) => {
    if (!req.destroyed && !req.closed) {
      req.write(grpcFrame(encodeClientPacket(field, body)));
    }
  };

  let tick = 0;

  const sendTick = () => {
    tick += 1;
    const phase = tick * 0.28 + pilot.callsign.length;
    const jitterSpeed = pilot.isLanded ? 0 : Math.max(0, pilot.speed + Math.sin(phase) * 18);
    const jitterHeading = pilot.isLanded ? pilot.heading : (pilot.heading + Math.sin(phase * 0.4) * 6 + 360) % 360;
    const jitterAlt = pilot.isLanded ? pilot.altitude : Math.max(10, pilot.altitude + Math.cos(phase) * 25);
    const shieldWobble = (v) => Math.max(0, Math.min(100, v + Math.sin(phase) * 3));

    const posBuf = encodePosition({
      callsign: pilot.callsign,
      coords: {
        x: pilot.baseCoords.x + (pilot.isLanded ? 0 : Math.cos(phase * 0.3) * 180),
        y: pilot.baseCoords.y + (pilot.isLanded ? 0 : Math.sin(phase * 0.3) * 180),
        z: pilot.baseCoords.z + (pilot.isLanded ? 0 : Math.sin(phase * 0.5) * 20),
      },
      referenceFrame: pilot.referenceFrame,
      aim: {
        x: Math.sin((jitterHeading * Math.PI) / 180),
        y: Math.cos((jitterHeading * Math.PI) / 180),
        z: 0,
        heading: jitterHeading,
        pitch: pilot.isLanded ? 0 : pilot.pitch + Math.sin(phase) * 3,
        roll: pilot.isLanded ? 0 : pilot.roll + Math.cos(phase * 0.7) * 5,
      },
      altitude: jitterAlt,
      radarAltitude: pilot.isLanded ? 0 : Math.max(0, pilot.radarAltitude + Math.cos(phase) * 12),
      speed: jitterSpeed,
      isLanded: pilot.isLanded,
    });
    send(2, posBuf);

    const statusBuf = encodeStatus({
      ...pilot,
      shipHealth: pilot.shipHealth
        ? {
            ...pilot.shipHealth,
            shieldLevel: shieldWobble(pilot.shipHealth.shieldLevel),
            shieldFaces: pilot.shipHealth.shieldFaces.map(shieldWobble),
          }
        : null,
    });
    send(3, statusBuf);

    // Send initial discrete event & alert once after stream settles
    if (tick === 1 && pilot.event) {
      send(4, Buffer.concat([fVarint(1, pilot.event.kind), fString(2, pilot.event.detail)]));
    }
    if (tick === 2 && pilot.alert) {
      send(
        5,
        Buffer.concat([
          fVarint(1, pilot.alert.kind),
          fString(2, pilot.alert.message),
          fString(4, pilot.shipName),
        ]),
      );
    }
  };

  sendTick();
  const timer = setInterval(sendTick, TICK_MS);

  return {
    close() {
      clearInterval(timer);
      try {
        req.end();
      } catch {}
      try {
        client.close();
      } catch {}
    },
  };
}

async function main() {
  console.log(`Connecting ${FLEET.length} fake pilots to ${GRPC_URL} (auth via ${HTTP_URL})...`);
  const streams = [];

  for (const pilot of FLEET) {
    const token = await getDevToken(pilot.callsign);
    const stream = openPilotStream(pilot, token);
    streams.push(stream);
    console.log(`  [+] ${pilot.callsign} (${pilot.shipName}) streaming`);
  }

  console.log(`\nLive! Streaming at ${(1000 / TICK_MS).toFixed(1)} Hz. Press Ctrl+C to disconnect all pilots.`);

  const shutdown = () => {
    console.log('\nDisconnecting fake pilots...');
    for (const s of streams) s.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  console.error('Fatal:', err);
  process.exit(1);
});
