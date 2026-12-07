/**
 * @format
 */

import { AppRegistry } from 'react-native';
import App from './App';
import { name as appName } from './app.json';

// The foreground service (react-native-background-actions) registers its own
// headless task when `BackgroundService.start()` runs, so nothing extra is
// needed here. See src/services/locationService.ts.
AppRegistry.registerComponent(appName, () => App);
