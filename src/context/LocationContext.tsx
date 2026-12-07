import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { Alert } from 'react-native';
import {
  getLocationCount,
  getLocationsBySession,
  LocationRecord,
} from '../database/locationDB';
import {
  openLocationSettings,
  pauseTracking,
  resumeTracking,
  startAutoTracking,
  subscribeTracker,
  TrackerIssue,
  TrackerStatus,
} from '../services/locationService';
import { getActiveSessionId } from '../services/tripManager';

interface LocationContextType {
  isTrackingActive: boolean;
  trackerStatus: TrackerStatus;
  locationCount: number;
  lastLocations: LocationRecord[];
  refreshLocations: () => Promise<void>;
  pauseTracking: () => Promise<void>;
  resumeTracking: () => Promise<void>;
  openLocationSettings: () => void;
}

const LocationContext = createContext<LocationContextType>({
  isTrackingActive: false,
  trackerStatus: { tracking: false, issue: null, permissionGranted: false },
  locationCount: 0,
  lastLocations: [],
  refreshLocations: async () => {},
  pauseTracking: async () => {},
  resumeTracking: async () => {},
  openLocationSettings: () => {},
});

const INITIAL_STATUS: TrackerStatus = {
  tracking: false,
  issue: null,
  permissionGranted: false,
};

export function LocationProvider({ children }: { children: React.ReactNode }) {
  const [trackerStatus, setTrackerStatus] = useState<TrackerStatus>(INITIAL_STATUS);
  const [locationCount, setLocationCount] = useState(0);
  const [lastLocations, setLastLocations] = useState<LocationRecord[]>([]);
  const lastIssueRef = useRef<TrackerIssue>(null);

  const refreshLocations = useCallback(async () => {
    const activeSessionId = getActiveSessionId();
    const [locations, count] = await Promise.all([
      activeSessionId !== null
        ? getLocationsBySession(activeSessionId)
        : Promise.resolve<LocationRecord[]>([]),
      getLocationCount(),
    ]);
    setLastLocations(locations);
    setLocationCount(count);
  }, []);

  // Start hands-free tracking as soon as the app mounts.
  useEffect(() => {
    const unsubscribe = subscribeTracker(setTrackerStatus);
    startAutoTracking();
    return unsubscribe;
  }, []);

  // Warn (once per transition) when permissions or GPS get in the way.
  useEffect(() => {
    if (trackerStatus.issue !== null) {
      if (trackerStatus.issue !== lastIssueRef.current) {
        lastIssueRef.current = trackerStatus.issue;
        Alert.alert(
          trackerStatus.issue === 'location'
            ? 'Location is off'
            : 'Location permission needed',
          trackerStatus.issue === 'location'
            ? 'Turn on GPS/location so Location Tracker can keep recording your trips automatically.'
            : 'Allow location access for Location Tracker so it can record your trips automatically.',
          [
            { text: 'Open Settings', onPress: openLocationSettings },
            { text: 'Later', style: 'cancel' },
          ],
        );
      }
    } else {
      lastIssueRef.current = null;
    }
  }, [trackerStatus.issue]);

  useEffect(() => {
    refreshLocations();
  }, [refreshLocations]);

  return (
    <LocationContext.Provider
      value={{
        isTrackingActive: trackerStatus.tracking,
        trackerStatus,
        locationCount,
        lastLocations,
        refreshLocations,
        pauseTracking,
        resumeTracking,
        openLocationSettings,
      }}>
      {children}
    </LocationContext.Provider>
  );
}

export function useLocation() {
  return useContext(LocationContext);
}
