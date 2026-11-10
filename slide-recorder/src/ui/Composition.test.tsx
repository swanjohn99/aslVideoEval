import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { layouts } from '../layout';
import { Composition } from './Composition';

afterEach(cleanup);

describe('desktop camera composition', () => {
  it('attaches the live camera directly, replaces it, and detaches it on unmount', () => {
    const camera = { id: 'camera' } as MediaStream;
    const replacement = { id: 'replacement' } as MediaStream;
    const { rerender, unmount, container } = render(<Composition camera={camera} layout="50" />);
    const video = screen.getByLabelText('Live camera') as HTMLVideoElement;
    expect(video.srcObject).toBe(camera);
    expect(video.autoplay).toBe(true);
    expect(video.muted).toBe(true);
    expect(container.querySelector('canvas')).toBeNull();
    expect(container.querySelectorAll('video')).toHaveLength(1);
    rerender(<Composition camera={replacement} layout="50" />);
    expect(video.srcObject).toBe(replacement);
    rerender(<Composition camera={null} layout="50" />);
    expect(video.srcObject).toBeNull();
    rerender(<Composition camera={camera} layout="50" />);
    unmount();
    expect(video.srcObject).toBeNull();
  });

  it.each(layouts)('reserves the correct physical slides and camera areas for $label', ({ value, fraction }) => {
    const { container } = render(<Composition camera={null} layout={value} />);
    expect(screen.getByLabelText('Camera and detached page placement')).toHaveAttribute('data-slides-fraction', String(fraction));
    expect(screen.getByLabelText('Reserved page area')).toHaveStyle({ width: `${fraction * 100}%` });
    const cameraPane = container.querySelector('.camera-placement');
    expect(cameraPane).toHaveStyle({ left: `${fraction * 100}%`, width: `${(1 - fraction) * 100}%` });
    expect(cameraPane?.hasAttribute('hidden')).toBe(fraction === 1);
  });

  it('keeps the same camera attached while changing layouts, including Page only', () => {
    const camera = { id: 'camera' } as MediaStream;
    const { rerender } = render(<Composition camera={camera} layout="50" />);
    const video = screen.getByLabelText('Live camera') as HTMLVideoElement;
    rerender(<Composition camera={camera} layout="100" />);
    expect(video.srcObject).toBe(camera);
    expect(video.parentElement).toHaveAttribute('hidden');
    rerender(<Composition camera={camera} layout="75" />);
    expect(video.srcObject).toBe(camera);
    expect(video.parentElement).not.toHaveAttribute('hidden');
  });

  it('shows recording state over the camera preview without adding it to a capture canvas', () => {
    const camera = { id: 'camera' } as MediaStream;
    const { rerender, container } = render(<Composition camera={camera} layout="50" recordingPhase="armed" />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    rerender(<Composition camera={camera} layout="50" recordingPhase="recording" />);
    expect(screen.getByRole('status')).toHaveTextContent('Rec');
    expect(screen.getByRole('status')).toHaveClass('camera-recording-indicator', 'recording');

    rerender(<Composition camera={camera} layout="50" recordingPhase="paused" />);
    expect(screen.getByRole('status')).toHaveTextContent('Paused');

    rerender(<Composition camera={camera} layout="50" recordingPhase="finalizing" />);
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(container.querySelector('canvas')).toBeNull();
  });
});
