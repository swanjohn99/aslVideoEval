import {RELEASE_ID} from './release-id.js';
import {studioAssets} from './studio-shell-assets.js';
import {installStudioWorker} from './studio-shell.js';

installStudioWorker(self,RELEASE_ID,studioAssets);
