import { useState } from 'react';
import { api, type Capture, type Evidence } from '../api.ts';

export interface Mark {
  box: NonNullable<Evidence['box']>;
  label: string;
}

/** Capture d'une page ; `children` place des repères (positions en % de l'image). */
export function CaptureImage({
  auditId,
  capture,
  children,
}: {
  auditId: string;
  capture: Capture;
  children: (pos: (b: Mark['box']) => React.CSSProperties & { left: string; top: string }) => React.ReactNode;
}) {
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null);
  const size = capture.size ?? natural;
  const pos = (b: Mark['box']) => {
    const w = size?.width || 1;
    const h = size?.height || 1;
    return {
      left: `${(b.x / w) * 100}%`,
      top: `${(b.y / h) * 100}%`,
      width: `${(b.width / w) * 100}%`,
      height: `${(b.height / h) * 100}%`,
    };
  };
  return (
    <div className="page" style={{ maxWidth: Math.min(960, capture.viewport.width) }}>
      <img
        src={api.captureUrl(auditId, capture.id)}
        alt={`Capture de ${capture.title ?? capture.url}`}
        onLoad={(e) => setNatural({ width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight })}
      />
      {size && children(pos)}
    </div>
  );
}
