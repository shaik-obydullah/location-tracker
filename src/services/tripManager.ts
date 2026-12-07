import {
  createSession,
  endSession,
  getLastLocation,
  getOpenSession,
  insertLocation,
} from '../database/locationDB';

/**
 * Auto-split logic: a "trip" is a session that starts when the vehicle starts
 * moving and ends after it has been stationary for a while. This lets History
 * show one row per leg (e.g. shop -> restaurant -> home) instead of one giant
 * session for the whole day.
 */

const START_DISTANCE_M = 50;
const STOP_DISTANCE_M = 30;
const STOP_DURATION_MS = 3 * 60 * 1000;
const MOVING_SPEED_MS = 1.5;
const PENDING_LIMIT = 20;

export interface PositionLike {
  coords: {
    latitude: number;
    longitude: number;
    accuracy: number | null;
    speed: number | null;
  };
}

interface Point {
  latitude: number;
  longitude: number;
  accuracy: number | null;
  speed: number | null;
}

let lastPoint: Point | null = null;
let activeSessionId: number | null = null;
let pending: Point[] = [];
let stopTimer: ReturnType<typeof setTimeout> | null = null;
let lastMovementAt = 0;
let initialized = false;
let initPromise: Promise<void> | null = null;

let queue: Promise<void> = Promise.resolve();

function enqueue(task: () => Promise<void>): Promise<void> {
  queue = queue.then(task).catch((error) => {
    console.error('[TripManager] task failed:', error);
  });
  return queue;
}

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

function distanceMeters(a: Point, b: Point): number {
  const earthRadius = 6371000;
  const dLat = toRadians(b.latitude - a.latitude);
  const dLon = toRadians(b.longitude - a.longitude);
  const lat1 = toRadians(a.latitude);
  const lat2 = toRadians(b.latitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * earthRadius * Math.asin(Math.sqrt(h));
}

function clearStopTimer(): void {
  if (stopTimer !== null) {
    clearTimeout(stopTimer);
    stopTimer = null;
  }
}

function scheduleStopCheck(): void {
  clearStopTimer();
  stopTimer = setTimeout(() => {
    stopTimer = null;
    enqueue(async () => {
      if (activeSessionId === null) return;
      if (Date.now() - lastMovementAt >= STOP_DURATION_MS) {
        await finishSession();
      } else {
        scheduleStopCheck();
      }
    });
  }, STOP_DURATION_MS);
}

async function finishSession(): Promise<void> {
  const id = activeSessionId;
  activeSessionId = null;
  clearStopTimer();
  pending = lastPoint !== null ? [lastPoint] : [];
  if (id === null) return;
  try {
    await endSession(id);
    console.log('[TripManager] Trip ended, session', id);
  } catch (error) {
    console.error('[TripManager] Failed to end session:', error);
  }
}

async function ensureInitialized(): Promise<void> {
  if (initialized) return;
  if (initPromise !== null) return initPromise;

  initPromise = (async () => {
    try {
      const openSession = await getOpenSession();
      if (openSession !== null) {
        activeSessionId = openSession.id;
        lastMovementAt = Date.now();
        console.log('[TripManager] Resuming open session', openSession.id);
      }

      const last = await getLastLocation();
      if (last !== null) {
        lastPoint = {
          latitude: last.latitude,
          longitude: last.longitude,
          accuracy: last.accuracy,
          speed: last.speed,
        };
      }
    } catch (error) {
      console.error('[TripManager] Init failed:', error);
    } finally {
      initialized = true;
      initPromise = null;
    }
  })();

  return initPromise;
}

async function savePoint(point: Point, sessionId: number): Promise<void> {
  try {
    await insertLocation(
      point.latitude,
      point.longitude,
      point.accuracy,
      point.speed,
      sessionId,
    );
  } catch (error) {
    console.error('[TripManager] Failed to save point:', error);
  }
}

async function processPosition(position: PositionLike): Promise<void> {
  await ensureInitialized();

  const point: Point = {
    latitude: position.coords.latitude,
    longitude: position.coords.longitude,
    accuracy: position.coords.accuracy ?? null,
    speed: position.coords.speed ?? null,
  };
  const now = Date.now();

  if (lastPoint === null) {
    lastPoint = point;
    if (activeSessionId !== null) {
      await savePoint(point, activeSessionId);
      lastMovementAt = now;
      scheduleStopCheck();
    } else {
      pending.push(point);
    }
    return;
  }

  const moved = distanceMeters(lastPoint, point);
  const speedSaysMoving =
    point.speed !== null && point.speed > MOVING_SPEED_MS;

  if (activeSessionId !== null) {
    await savePoint(point, activeSessionId);
    if (moved >= STOP_DISTANCE_M || speedSaysMoving) {
      lastMovementAt = now;
    }
    scheduleStopCheck();
  } else {
    pending.push(point);
    if (pending.length > PENDING_LIMIT) pending.shift();

    if (moved >= START_DISTANCE_M || speedSaysMoving) {
      const sessionId = await createSession();
      activeSessionId = sessionId;
      for (const buffered of pending) {
        await savePoint(buffered, sessionId);
      }
      pending = [];
      lastMovementAt = now;
      scheduleStopCheck();
      console.log('[TripManager] Trip started, session', sessionId);
    }
  }

  lastPoint = point;
}

export function handlePosition(position: PositionLike): Promise<void> {
  return enqueue(() => processPosition(position));
}

export async function stopActiveSession(): Promise<void> {
  await enqueue(finishSession);
}

export function getActiveSessionId(): number | null {
  return activeSessionId;
}

/** Clears in-memory trip state (call after wiping the database). */
export function resetTripManager(): void {
  clearStopTimer();
  lastPoint = null;
  activeSessionId = null;
  pending = [];
  lastMovementAt = 0;
  initialized = false;
  initPromise = null;
  queue = Promise.resolve();
}
