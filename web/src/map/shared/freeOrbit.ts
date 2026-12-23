import * as THREE from 'three';

/**
 * Pure orientation math for an unrestricted, trackball-style orbit camera.
 *
 * The camera orientation is a quaternion expressed relative to the orbit
 * frame. The camera looks down its local -Z toward the orbit target and its
 * local +Y is screen up, so the eye sits at `orientation * (0, 0, distance)`.
 * Drags rotate about the camera's own axes, which avoids the pole flips and
 * gimbal lock of spherical (theta/phi) orbits.
 */

export const FREE_ORBIT_RAD_PER_PX = 0.0055;

const AXIS_X = new THREE.Vector3(1, 0, 0);
const AXIS_Y = new THREE.Vector3(0, 1, 0);
const AXIS_Z = new THREE.Vector3(0, 0, 1);
const ORIGIN = new THREE.Vector3(0, 0, 0);

const tmpYaw = new THREE.Quaternion();
const tmpPitch = new THREE.Quaternion();
const tmpMatrix = new THREE.Matrix4();
const tmpEye = new THREE.Vector3();

/** Orientation whose eye sits along `eyeDir` from the target, with `up` as screen up. */
export function orientationFromEyeDirection(
  eyeDir: THREE.Vector3,
  up: THREE.Vector3 = AXIS_Y,
  out: THREE.Quaternion = new THREE.Quaternion(),
): THREE.Quaternion {
  tmpMatrix.lookAt(eyeDir, ORIGIN, up);
  return out.setFromRotationMatrix(tmpMatrix);
}

/** Eye direction (unit, from target toward the camera) for an orientation. */
export function eyeDirectionOf(
  orientation: THREE.Quaternion,
  out: THREE.Vector3 = new THREE.Vector3(),
): THREE.Vector3 {
  return out.set(0, 0, 1).applyQuaternion(orientation);
}

/**
 * Applies a pixel drag as a rotation about the camera's own axes:
 * horizontal drags yaw around screen-up, vertical drags pitch around screen-right.
 * Works through the poles and below the target without any clamping.
 */
export function orbitOrientation(
  orientation: THREE.Quaternion,
  dxPx: number,
  dyPx: number,
  out: THREE.Quaternion = new THREE.Quaternion(),
): THREE.Quaternion {
  tmpYaw.setFromAxisAngle(AXIS_Y, -dxPx * FREE_ORBIT_RAD_PER_PX);
  tmpPitch.setFromAxisAngle(AXIS_X, -dyPx * FREE_ORBIT_RAD_PER_PX);
  out.copy(orientation).multiply(tmpYaw).multiply(tmpPitch);
  return out.normalize();
}

/** Upright default view: looks down at ~40 degrees from the frame's up axis. */
export function defaultOrbitOrientation(
  yaw = Math.PI * 0.25,
  polar = Math.PI * 0.34,
  out: THREE.Quaternion = new THREE.Quaternion(),
): THREE.Quaternion {
  const sinPolar = Math.sin(polar);
  tmpEye.set(sinPolar * Math.sin(yaw), Math.cos(polar), sinPolar * Math.cos(yaw));
  return orientationFromEyeDirection(tmpEye, AXIS_Y, out);
}

/** Keeps the current azimuth around the frame's up axis but sets the polar angle. */
export function withPolarAngle(
  orientation: THREE.Quaternion,
  polar: number,
  out: THREE.Quaternion = new THREE.Quaternion(),
): THREE.Quaternion {
  const eye = eyeDirectionOf(orientation);
  const yaw = Math.atan2(eye.x, eye.z);
  const sinPolar = Math.sin(polar);
  tmpEye.set(sinPolar * Math.sin(yaw), Math.cos(polar), sinPolar * Math.cos(yaw));
  return orientationFromEyeDirection(tmpEye, AXIS_Y, out);
}

/** Unit screen-up vector of the camera for an orientation. */
export function screenUpOf(
  orientation: THREE.Quaternion,
  out: THREE.Vector3 = new THREE.Vector3(),
): THREE.Vector3 {
  return out.set(0, 1, 0).applyQuaternion(orientation);
}

const tmpRoll = new THREE.Quaternion();

/**
 * Rolls the camera about its own forward (eye) axis. The eye position is
 * unchanged; only the screen-up direction turns.
 */
export function rollOrientation(
  orientation: THREE.Quaternion,
  angleRad: number,
  out: THREE.Quaternion = new THREE.Quaternion(),
): THREE.Quaternion {
  tmpRoll.setFromAxisAngle(AXIS_Z, angleRad);
  out.copy(orientation).multiply(tmpRoll);
  return out.normalize();
}

export interface FreeMoveInput {
  forward: number;
  strafe: number;
  vertical: number;
}

/**
 * Camera-relative move direction in the coordinate space of `orientation`.
 * Forward is the view direction (camera -Z), strafe is screen-right, and
 * vertical is screen-up. Diagonal input is normalized.
 */
export function freeMoveDirection(
  orientation: THREE.Quaternion,
  input: FreeMoveInput,
  out: THREE.Vector3 = new THREE.Vector3(),
): THREE.Vector3 {
  out.set(input.strafe, input.vertical, -input.forward);
  if (out.lengthSq() > 1) out.normalize();
  return out.applyQuaternion(orientation);
}

/** Movement speed that scales with distance to the target, doubled-up with Shift. */
export function freeMoveSpeed(distance: number, minSpeed: number, fast: boolean): number {
  const base = Math.max(distance * 0.9, minSpeed);
  return fast ? base * 4 : base;
}
