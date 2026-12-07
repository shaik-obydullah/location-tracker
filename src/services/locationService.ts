import { AppState, Linking, PermissionsAndroid, Platform } from 'react-native';
import Geolocation from 'react-native-geolocation-service';
import BackgroundService from 'react-native-background-actions';
import { handlePosition, stopActiveSession } from './tripManager';

export type TrackerIssue = 'permission' | 'location' | null;

export interface TrackerStatus {
  /** A location watch is currently subscribed. */
  tracking: boolean;
  /** Something is preventing reliable tracking. */
  issue: TrackerIssue;
  permissionGranted: boolean;
}

interface WatchError {
  code: number;
  message: string;
}

// react-native-geolocation-service PositionError values (avoid a runtime import).
const POSITION_DENIED = 1;
const POSITION_UNAVAILABLE = 2;
const SETTINGS_NOT_SATISFIED = 5;

const SERVICE_TASK_NAME = 'LocationTrackerService';
const SERVICE_TITLE = 'Location Tracker';
const SERVICE_DESC = 'Recording your trips';
const LOCATION_OFF_DESC = 'Location is OFF - turn on GPS to keep recording';
const PERMISSION_DESC = 'Location permission needed';
const MONITOR_INTERVAL_MS = 15000;

const WATCH_OPTIONS = {
  enableHighAccuracy: true,
  distanceFilter: 20,
  interval: 30000,
  fastestInterval: 15000,
  showLocationDialog: false,
  forceRequestLocation: true,
  useLocation: true,
};

let watchId: number | null = null;
let monitorTimer: ReturnType<typeof setInterval> | null = null;
let appStateSub: { remove: () => void } | null = null;
let serviceTaskResolve: (() => void) | null = null;
let serviceStarting = false;
let autoTracking = false;
let pausedByUser = false;
let permissionRequested = false;
let ensuring = false;
let lastFixAt = 0;

let status: TrackerStatus = {
  tracking: false,
  issue: null,
  permissionGranted: false,
};

const listeners = new Set<(next: TrackerStatus) => void>();

function setStatus(patch: Partial<TrackerStatus>): void {
  status = { ...status, ...patch };
  listeners.forEach((listener) => listener(status));
}

export function subscribeTracker(
  listener: (next: TrackerStatus) => void,
): () => void {
  listeners.add(listener);
  listener(status);
  return () => {
    listeners.delete(listener);
  };
}

export function getTrackerStatus(): TrackerStatus {
  return status;
}

function updateNotification(description: string): void {
  if (Platform.OS === 'android' && BackgroundService.isRunning()) {
    BackgroundService.updateNotification({ taskDesc: description }).catch(
      () => {},
    );
  }
}

async function hasLocationPermission(): Promise<boolean> {
  if (Platform.OS === 'ios') {
    const auth = await Geolocation.requestAuthorization('always');
    return auth === 'granted';
  }
  return PermissionsAndroid.check(
    PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
  );
}

export async function requestLocationPermission(): Promise<boolean> {
  if (Platform.OS === 'ios') {
    const auth = await Geolocation.requestAuthorization('always');
    return auth === 'granted';
  }
  const granted = await PermissionsAndroid.request(
    PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
    {
      title: 'Location permission',
      message:
        'Location Tracker records your route automatically so you can review your trips.',
      buttonPositive: 'Allow',
      buttonNegative: 'Deny',
    },
  );
  return granted === PermissionsAndroid.RESULTS.GRANTED;
}

function probeLocation(): Promise<'on' | 'off' | 'denied' | 'unknown'> {
  return new Promise((resolve) => {
    Geolocation.getCurrentPosition(
      () => resolve('on'),
      (error: WatchError) => {
        if (error.code === POSITION_DENIED) {
          resolve('denied');
        } else if (
          error.code === POSITION_UNAVAILABLE ||
          error.code === SETTINGS_NOT_SATISFIED
        ) {
          resolve('off');
        } else {
          resolve('unknown');
        }
      },
      {
        enableHighAccuracy: true,
        timeout: 10000,
        maximumAge: 60000,
        showLocationDialog: false,
      },
    );
  });
}

export function openLocationSettings(): void {
  if (Platform.OS === 'android') {
    Linking.sendIntent('android.settings.LOCATION_SOURCE_SETTINGS').catch(
      () => {
        Linking.openSettings().catch(() => {});
      },
    );
  } else {
    Linking.openSettings().catch(() => {});
  }
}

function clearWatchOnly(): void {
  if (watchId !== null) {
    Geolocation.clearWatch(watchId);
    watchId = null;
  }
}

function onWatchError(error: WatchError): void {
  console.error('[LocationService] watch error', error.code, error.message);
  if (error.code === POSITION_DENIED) {
    clearWatchOnly();
    setStatus({ issue: 'permission', tracking: false });
    updateNotification(PERMISSION_DESC);
  } else if (
    error.code === POSITION_UNAVAILABLE ||
    error.code === SETTINGS_NOT_SATISFIED
  ) {
    clearWatchOnly();
    setStatus({ issue: 'location', tracking: false });
    updateNotification(LOCATION_OFF_DESC);
  }
}

export function startWatch(): void {
  if (watchId !== null) return;
  watchId = Geolocation.watchPosition(
    (position) => {
      lastFixAt = Date.now();
      setStatus({ tracking: true, issue: null, permissionGranted: true });
      updateNotification(SERVICE_DESC);
      handlePosition(position);
    },
    onWatchError,
    WATCH_OPTIONS,
  );
  setStatus({ tracking: true });
}

export function stopWatch(): void {
  clearWatchOnly();
  setStatus({ tracking: false });
}

async function startForegroundService(): Promise<void> {
  if (Platform.OS !== 'android') return;
  if (BackgroundService.isRunning() || serviceStarting) return;

  serviceStarting = true;
  try {
    const task = () =>
      new Promise<void>((resolve) => {
        serviceTaskResolve = resolve;
        // The headless task can run in a fresh JS context after a process
        // restart, so make sure the watch is running from here too.
        startWatch();
      });

    await BackgroundService.start(task, {
      taskName: SERVICE_TASK_NAME,
      taskTitle: SERVICE_TITLE,
      taskDesc: SERVICE_DESC,
      taskIcon: { name: 'ic_launcher', type: 'mipmap' },
      color: '#00b894',
      foregroundServiceType: ['location'],
    });
  } catch (error) {
    console.error('[LocationService] Failed to start foreground service:', error);
  } finally {
    serviceStarting = false;
  }
}

async function stopForegroundService(): Promise<void> {
  if (Platform.OS !== 'android') return;
  if (!BackgroundService.isRunning()) return;
  try {
    serviceTaskResolve?.();
    serviceTaskResolve = null;
    await BackgroundService.stop();
  } catch (error) {
    console.error('[LocationService] Failed to stop foreground service:', error);
  }
}

async function ensureTracking(allowPermissionPrompt: boolean): Promise<boolean> {
  if (pausedByUser) return false;
  if (ensuring) return false;
  ensuring = true;

  try {
    let granted = await hasLocationPermission();
    if (!granted && allowPermissionPrompt && !permissionRequested) {
      permissionRequested = true;
      granted = await requestLocationPermission();
    }
    setStatus({ permissionGranted: granted });

    if (!granted) {
      setStatus({ issue: 'permission', tracking: false });
      updateNotification(PERMISSION_DESC);
      return false;
    }

    // A recent fix is proof enough; avoid poking the GPS every 15s.
    if (watchId !== null && Date.now() - lastFixAt < MONITOR_INTERVAL_MS * 3) {
      setStatus({ issue: null });
      return true;
    }

    const locationState = await probeLocation();
    if (locationState === 'denied') {
      setStatus({ issue: 'permission', tracking: false });
      updateNotification(PERMISSION_DESC);
      return false;
    }
    if (locationState === 'off') {
      setStatus({ issue: 'location', tracking: false });
      updateNotification(LOCATION_OFF_DESC);
      // Keep the foreground service alive so we can resume on our own.
      await startForegroundService();
      return false;
    }

    setStatus({ issue: null });
    await startForegroundService();
    startWatch();
    updateNotification(SERVICE_DESC);
    return true;
  } catch (error) {
    console.error('[LocationService] ensureTracking failed:', error);
    return false;
  } finally {
    ensuring = false;
  }
}

function startMonitor(): void {
  if (monitorTimer === null) {
    monitorTimer = setInterval(() => {
      ensureTracking(false);
    }, MONITOR_INTERVAL_MS);
  }
  if (appStateSub === null) {
    appStateSub = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        ensureTracking(false);
      }
    });
  }
}

/** Starts automatic, hands-free tracking. Safe to call more than once. */
export async function startAutoTracking(): Promise<void> {
  if (autoTracking) return;
  autoTracking = true;
  pausedByUser = false;
  await ensureTracking(true);
  startMonitor();
}

/** User-initiated pause: stops the watch, ends the current trip, hides the notification. */
export async function pauseTracking(): Promise<void> {
  pausedByUser = true;
  autoTracking = false;
  clearWatchOnly();
  setStatus({ tracking: false });
  if (monitorTimer !== null) {
    clearInterval(monitorTimer);
    monitorTimer = null;
  }
  if (appStateSub !== null) {
    appStateSub.remove();
    appStateSub = null;
  }
  await stopActiveSession();
  await stopForegroundService();
}

/** Resumes automatic tracking after a pause. */
export async function resumeTracking(): Promise<void> {
  pausedByUser = false;
  autoTracking = false;
  await startAutoTracking();
}
