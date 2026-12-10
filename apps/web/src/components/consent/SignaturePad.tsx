import { useEffect, useRef } from "react";
import { Button } from "@medveris/ui";

/** A drawn signature captured as a PNG data URL. Clearing it resets the value. */
export function SignaturePad({ label, onChange }: { label: string; onChange: (dataUrl: string | null) => void }) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const drawing = useRef(false);
  const drawn = useRef(false);

  useEffect(() => {
    const context = canvas.current?.getContext("2d");
    if (!context) return;
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.current!.width, canvas.current!.height);
    context.lineWidth = 2;
    context.lineCap = "round";
    context.strokeStyle = "#111827";
  }, []);

  const point = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: ((event.clientX - rect.left) / rect.width) * event.currentTarget.width, y: ((event.clientY - rect.top) / rect.height) * event.currentTarget.height };
  };

  function start(event: React.PointerEvent<HTMLCanvasElement>) {
    const context = event.currentTarget.getContext("2d");
    if (!context) return;
    drawing.current = true;
    const { x, y } = point(event);
    context.beginPath();
    context.moveTo(x, y);
  }

  function move(event: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawing.current) return;
    const context = event.currentTarget.getContext("2d");
    if (!context) return;
    const { x, y } = point(event);
    context.lineTo(x, y);
    context.stroke();
    drawn.current = true;
  }

  function end() {
    if (!drawing.current) return;
    drawing.current = false;
    if (drawn.current && canvas.current) onChange(canvas.current.toDataURL("image/png"));
  }

  function clear() {
    const context = canvas.current?.getContext("2d");
    if (!context || !canvas.current) return;
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.current.width, canvas.current.height);
    drawn.current = false;
    onChange(null);
  }

  return (
    <div className="mv-stack" style={{ gap: 4 }}>
      <span className="mv-field__label">{label}</span>
      <canvas ref={canvas} width={480} height={140} aria-label={label} role="img"
        style={{ width: "100%", maxWidth: 480, height: 140, border: "1px solid var(--mv-border, #d1d5db)", borderRadius: 6, touchAction: "none", background: "#fff" }}
        onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerLeave={end} />
      <div><Button type="button" size="sm" variant="ghost" onClick={clear}>Clear</Button></div>
    </div>
  );
}
