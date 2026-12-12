import {optimizeAttachmentImage} from './image-optimization.js';

// One request per worker. The client owns worker lifetime and cancellation.
self.onmessage=async({data})=>{
  try{self.postMessage({result:await optimizeAttachmentImage(data.file)});}
  catch(error){
    self.postMessage({error:{code:error.code||'IMAGE_PREPARATION_FAILED',
      message:error.code?error.message:'Picture preparation failed. Choose another picture or try again.'}});
  }
};
