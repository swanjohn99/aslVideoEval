export function composerModeLabels({isStudyMaterial = false, hasVideo = false} = {}) {
  if (isStudyMaterial) {
    return {
      openButton: '+ Add instructions',
      stageButton: 'Add timestamped instructions',
      heading: hasVideo ? 'Add timestamped instructions' : 'Add instructions',
      placeholder: 'Add instructions for students…',
      recordButton: 'Record instruction video',
      uploadButton: 'Upload instruction video',
      recordTitle: 'Record instruction video',
      previewTitle: 'Preview instruction video'
    };
  }
  return {
    openButton: '+ Add comment',
    stageButton: 'Add timestamped comment',
    heading: hasVideo ? 'Add a timestamped comment' : 'Add a comment',
    placeholder: 'Share what you noticed…',
    recordButton: 'Record video comment',
    uploadButton: 'Upload video comment',
    recordTitle: 'Record video comment',
    previewTitle: 'Preview video comment'
  };
}
