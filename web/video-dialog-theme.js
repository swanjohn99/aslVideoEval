// Shared light-surface palette for recorder and video preview dialogs.
// Dialogs are launched from both light and dark pages; inherited --text and
// --muted values must never make controls unreadable on the white dialog.
export const videoDialogStyle = [
  'max-width:min(92vw,760px)',
  'width:100%',
  'border:1px solid #94a3b8',
  'border-radius:14px',
  'padding:22px',
  'background:#fff',
  'color:#000',
  'color-scheme:light',
  '--bg:#fff',
  '--panel:#fff',
  '--text:#000',
  '--muted:#374151',
  '--soft:#eef2f6',
  '--line:#94a3b8',
  '--mint:#075b9d',
  '--mint-ink:#fff',
  '--warm:#075b9d',
  '--danger:#b42318',
].join(';');
