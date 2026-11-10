import { useEffect, useRef } from 'react';
import type { RecordingPhase } from '../direct-recording';
import { layouts, type Layout } from '../layout';

export function Composition({ camera, layout, recordingPhase = 'idle' }: {
  camera: MediaStream | null;
  layout: Layout;
  recordingPhase?: RecordingPhase;
}) {
  const cameraVideo = useRef<HTMLVideoElement>(null);
  const slidesFraction = layouts.find((item) => item.value === layout)!.fraction;
  const showRecordingIndicator = recordingPhase === 'recording' || recordingPhase === 'paused';
  useEffect(() => {
    const video = cameraVideo.current;
    if (!video) return;
    video.srcObject = camera;
    return () => { video.srcObject = null; };
  }, [camera]);

  return (
    <div className="composition-surface" data-recorder-composition data-slides-fraction={slidesFraction} role="group" aria-label="Camera and detached page placement">
      <div className="slides-placement" style={{ width: `${slidesFraction * 100}%` }} aria-label="Reserved page area">
        <span>Presentation tab appears here</span>
      </div>
      <div className="camera-placement" style={{ left: `${slidesFraction * 100}%`, width: `${(1 - slidesFraction) * 100}%` }} hidden={slidesFraction === 1}>
        {/* A live video element keeps camera playback independent of canvas
            animation frames while the detached Slides window has focus. */}
        <video ref={cameraVideo} aria-label="Live camera" autoPlay playsInline muted />
        {!camera && <span>Enable your camera to preview it here</span>}
        {showRecordingIndicator && (
          <div className={`camera-recording-indicator ${recordingPhase}`} role="status" aria-live="polite">
            <span className="camera-recording-dot" aria-hidden="true" />
            {recordingPhase === 'paused' ? 'Paused' : 'Rec'}
          </div>
        )}
      </div>
    </div>
  );
}

/* Shared-tab capture composition retained for a future capture workflow.
import { fit, panes } from '../layout';
export function CapturedComposition({ slides, camera, layout }: { slides: MediaStream | null; camera: MediaStream | null; layout: Layout }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const slideVideo = useRef<HTMLVideoElement>(null);
  const cameraVideo = useRef<HTMLVideoElement>(null);
  useEffect(() => { if (slideVideo.current) slideVideo.current.srcObject = slides; return () => { if (slideVideo.current) slideVideo.current.srcObject = null; }; }, [slides]);
  useEffect(() => { if (cameraVideo.current) cameraVideo.current.srcObject = camera; return () => { if (cameraVideo.current) cameraVideo.current.srcObject = null; }; }, [camera]);
  useEffect(() => {
    let id = 0;
    const draw = () => {
      const context = canvas.current?.getContext('2d');
      if (context) {
        context.fillStyle = '#101827'; context.fillRect(0, 0, 1920, 1080);
        const p = panes(layout);
        for (const [video, pane] of [[slideVideo.current, p.slides], [cameraVideo.current, p.camera]] as const) {
          if (video?.srcObject && video.readyState >= 2 && pane.width) {
            const rect = fit(video.videoWidth, video.videoHeight, pane.x, pane.width);
            context.drawImage(video, rect.x, rect.y, rect.width, rect.height);
          }
        }
      }
      id = requestAnimationFrame(draw);
    };
    draw(); return () => cancelAnimationFrame(id);
  }, [slides, camera, layout]);
  const slidesFraction = layouts.find((item) => item.value === layout)?.fraction ?? 0.5;
  return <><video ref={slideVideo} hidden autoPlay playsInline muted /><video ref={cameraVideo} hidden autoPlay playsInline muted /><canvas ref={canvas} width={1920} height={1080} data-slides-fraction={slidesFraction} aria-label="Composed live preview" /></>;
}
*/
