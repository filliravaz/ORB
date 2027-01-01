export interface Vec3Dto {
  x: number;
  y: number;
  z: number;
}

export interface Direction3Dto {
  x: number;
  y: number;
  z: number;
  headingDeg: number;
  pitchDeg: number;
  rollDeg: number;
}

export interface PositionDto {
  callsign: string;
  coords: Vec3Dto | null;
  referenceFrame: string;
  aimDirection: Direction3Dto | null;
  altitude: number;
  radarAltitude: number;
  speed: number;
  isLanded: boolean;
}

export interface ActorHealthDto {
  health: number;
  oxygen: number;
  /** Limbs are absent when unknown: the game does not report injuries. */
  head?: string | null;
  torso?: string | null;
  leftArm?: string | null;
  rightArm?: string | null;
  leftLeg?: string | null;
  rightLeg?: string | null;
}

export interface ShipHealthDto {
  hull: number;
  /** Absent when unknown: the game does not report it. */
  armor?: number | null;
  shieldLevel: number;
  shieldFaces: number[];
}

export interface AnnunciatorsDto {
  radarLock: boolean;
  missileLock: boolean;
  missileIncoming: boolean;
  pwr: string;
  wpn: string;
  thr: string;
  shld: string;
  cool: string;
  qdrv: string;
  radr: string;
  prox: string;
  hit: string;
  misl: string;
}

export interface AmmoDto {
  overall: string;
  guns: string;
  missiles: string;
  torpedoes: string;
  bombs: string;
  decoyCount: number;
  noiseCount: number;
}

export interface FuelDto {
  hydrogen: number;
  /** Absent when the game does not report it: the server leaves null values out. */
  quantum?: number | null;
  boostReserves: number;
}

export interface StatusDto {
  callsign: string;
  shipName: string;
  shipClass: string;
  masterMode: string;
  qdrvSpooled: boolean;
  locomotion: string;
  crewRole: string;
  crimeStat: number;
  location: string;
  uecBalance: number;
  actorHealth: ActorHealthDto | null;
  shipHealth: ShipHealthDto | null;
  annunciators: AnnunciatorsDto | null;
  ammo: AmmoDto | null;
  fuel: FuelDto | null;
  extra: Record<string, string> | null;
  shardId?: string | null;
  shardName?: string | null;
}

export interface DiscreteEventDto {
  callsign: string;
  kind: string;
  detail: string;
}

export interface AlertDto {
  alertId: string;
  sender: string;
  kind: string;
  message: string;
  shipName: string;
  timestampMs: number;
  ackedBy: string[];
}

export interface AlertAckDto {
  alertId: string;
  ackedBy: string;
  timestampMs: number;
}

export interface PilotSnapshotDto {
  pilotId: string;
  callsign: string;
  connectedAtMs: number;
  lastSeenMs: number;
  position: PositionDto | null;
  status: StatusDto | null;
  profile?: FeedProfileDto | null;
}

export interface ShardDto {
  key: string;
  label: string;
  colorIndex: number;
  region: string | null;
  shardId: string | null;
  shardName: string | null;
  pilotIds: string[];
  isTarget?: boolean;
}

export interface ExcludedPilotDto {
  pilotId: string;
  callsign: string;
}

export interface FleetSnapshotDto {
  pilots: PilotSnapshotDto[];
  alerts: AlertDto[];
  shards?: ShardDto[];
  excludedPilotIds?: string[];
  freeTextViewersOnly?: boolean;
}

export interface PilotPresenceDto {
  callsign: string;
  onlinePilots: number;
}

export interface SelfPresenceDto {
  callsign: string;
}

/** What the pilot's client is told to send. */
export type FeedProfileDto = Omit<PilotProfileDto, 'userId' | 'revision'>;

export interface SelfTelemetrySnapshotDto {
  /** Absent when the client is offline: the server leaves null values out. */
  pilot?: PilotSnapshotDto | null;
  profile?: FeedProfileDto;
}

export interface ReplayTickDto {
  offsetMs: number;
  durationMs: number;
  speed: number;
  playing: boolean;
}

export type WsMessageType =
  | 'snapshot'
  | 'position'
  | 'status'
  | 'event'
  | 'alert'
  | 'ack'
  | 'pilotOnline'
  | 'pilotOffline'
  | 'shards'
  | 'excludedPilots'
  | 'commsPolicy'
  | 'profile'
  | 'replayTick';

export interface WsEnvelope<T = unknown> {
  type: WsMessageType | string;
  ts: number;
  pilotId?: string | null;
  data?: T | null;
}

export interface UserDto {
  id: string;
  callsign: string;
  avatarUrl: string | null;
  role: 'Member' | 'Admin' | string;
  isVerified: boolean;
  canViewTelemetry: boolean;
  isMuted?: boolean;
  isSsoAdmin?: boolean;
  canManageAdmins?: boolean;
}

export interface AdminUserDto extends UserDto {
  createdAt: string;
  lastLoginAt: string | null;
  activeTokenCount: number;
}

export interface PilotProfileDto {
  userId: string;
  revision: number;
  positionHz: number;
  statusHz: number;
  disabledFields: string[];
  disabledCategories: string[];
}

export interface RelayTokenDto {
  id: string;
  label: string;
  tokenPrefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
}

export interface CreatedRelayTokenDto {
  tokenId: string;
  label: string;
  tokenPrefix: string;
  rawToken: string;
  createdAt: string;
  expiresAt: string | null;
}

export type RecordingStatusCode = 0 | 1 | 2 | 3;

export interface RecordingSessionDto {
  id: string;
  name: string;
  startedByUserId: string | null;
  status: RecordingStatusCode | string;
  startedAt: string;
  endedAt: string | null;
  durationMs: number;
  peakPilotCount: number;
  frameCount: number;
  droppedFrameCount: number;
  fileSizeBytes: number;
  storageRelativePath: string;
  errorMessage: string | null;
}

export interface ActiveRecordingInfoDto {
  sessionId: string;
  name: string;
  startedAt: string;
  frameCount: number;
  droppedFrameCount: number;
  peakPilotCount: number;
  excludedPilots?: ExcludedPilotDto[];
}
