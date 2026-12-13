/**
 * expo-location in the phone emulator: the phone "is" at a fixed place (the BUE campus, El Shorouk), permission is
 * granted and location services are on, so apps that show nearby places, distances or a "use my location" button run
 * without a real GPS. The same API shapes as the real package (https://docs.expo.dev/versions/latest/sdk/location/).
 */
const HOME = { latitude: 30.1183, longitude: 31.6057, altitude: 230, accuracy: 15, altitudeAccuracy: 10, heading: 0, speed: 0 };

export const Accuracy = { Lowest: 1, Low: 2, Balanced: 3, High: 4, Highest: 5, BestForNavigation: 6 } as const;
export const PermissionStatus = { GRANTED: 'granted', DENIED: 'denied', UNDETERMINED: 'undetermined' } as const;
export const LocationActivityType = { Other: 1, AutomotiveNavigation: 2, Fitness: 3, OtherNavigation: 4, Airborne: 5 } as const;
export const GeofencingEventType = { Enter: 1, Exit: 2 } as const;

const permission = () => ({ status: 'granted', granted: true, canAskAgain: true, expires: 'never', android: { accuracy: 'fine' }, ios: { scope: 'whenInUse' } });
const position = () => ({ coords: { ...HOME }, timestamp: Date.now(), mocked: true });

export const LocationModule = {
  Accuracy, PermissionStatus, LocationActivityType, GeofencingEventType,
  requestForegroundPermissionsAsync: async () => permission(),
  getForegroundPermissionsAsync: async () => permission(),
  requestBackgroundPermissionsAsync: async () => permission(),
  getBackgroundPermissionsAsync: async () => permission(),
  requestPermissionsAsync: async () => permission(),
  getPermissionsAsync: async () => permission(),
  useForegroundPermissions: () => [permission(), async () => permission(), async () => permission()],
  useBackgroundPermissions: () => [permission(), async () => permission(), async () => permission()],
  hasServicesEnabledAsync: async () => true,
  enableNetworkProviderAsync: async () => {},
  getProviderStatusAsync: async () => ({ locationServicesEnabled: true, gpsAvailable: true, networkAvailable: true, passiveAvailable: true, backgroundModeEnabled: true }),
  getCurrentPositionAsync: async () => position(),
  getLastKnownPositionAsync: async () => position(),
  watchPositionAsync: async (_options: unknown, callback: (p: ReturnType<typeof position>) => void) => {
    const timer = setTimeout(() => callback(position()), 0);
    return { remove: () => clearTimeout(timer) };
  },
  watchHeadingAsync: async (callback: (h: { magHeading: number; trueHeading: number; accuracy: number }) => void) => {
    const timer = setTimeout(() => callback({ magHeading: 0, trueHeading: 0, accuracy: 3 }), 0);
    return { remove: () => clearTimeout(timer) };
  },
  getHeadingAsync: async () => ({ magHeading: 0, trueHeading: 0, accuracy: 3 }),
  geocodeAsync: async () => [{ latitude: HOME.latitude, longitude: HOME.longitude, altitude: HOME.altitude, accuracy: HOME.accuracy }],
  reverseGeocodeAsync: async () => [{
    city: 'El Shorouk', district: 'El Shorouk', street: 'Suez Desert Road', streetNumber: null, region: 'Cairo Governorate', subregion: null,
    country: 'Egypt', isoCountryCode: 'EG', postalCode: '11837', name: 'The British University in Egypt', timezone: 'Africa/Cairo', formattedAddress: 'The British University in Egypt, El Shorouk, Cairo, Egypt',
  }],
  isBackgroundLocationAvailableAsync: async () => false,
  startLocationUpdatesAsync: async () => {},
  stopLocationUpdatesAsync: async () => {},
  hasStartedLocationUpdatesAsync: async () => false,
  startGeofencingAsync: async () => {},
  stopGeofencingAsync: async () => {},
  hasStartedGeofencingAsync: async () => false,
  installWebGeolocationPolyfill: () => {},
};
