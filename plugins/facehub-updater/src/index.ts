import { registerPlugin } from '@capacitor/core';
import type { FaceHUBUpdaterPlugin } from './definitions';

const FaceHUBUpdater = registerPlugin<FaceHUBUpdaterPlugin>('FaceHUBUpdater');

export * from './definitions';
export { FaceHUBUpdater };
