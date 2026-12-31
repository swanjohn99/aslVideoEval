import {showToast} from '../clipboard-feedback.js';

export function formatLibraryCopyStatus(result,kind=''){
  if(result?.status==='saved'){
    return kind?'Copy saved to '+kind+' Library.':'Copy saved to Library.';
  }
  if(result?.status==='pending'){
    return 'Copy saved locally; sync pending. See Activity.';
  }
  return result?.error?.message||'Copy needs attention. See Activity.';
}

function toastCopyMessage(result,kind,successMessage){
  if(result.status==='saved'&&successMessage)return successMessage;
  return formatLibraryCopyStatus(result,kind);
}

export async function runAddToLibrary({catalog,source,kind,options={},includeKindInStatus=false,onStatus=undefined,notify=showToast,successMessage=undefined}){
  try{
    const result=await catalog.addCopy(source,kind,options);
    if(result?.status!=='saved'&&result?.status!=='pending'){
      throw Error(result?.error?.message||'Library copy needs attention. See Activity.');
    }
    const message=formatLibraryCopyStatus(result,includeKindInStatus?kind:'');
    onStatus?.(message,result);
    notify?.(toastCopyMessage(result,kind,successMessage),{error:false});
    return result;
  }catch(error){
    notify?.(error?.message||'Library copy needs attention. See Activity.',{error:true});
    throw error;
  }
}
