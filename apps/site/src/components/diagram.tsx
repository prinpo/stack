import { Cog, Terminal } from "lucide-react";
import { useId } from "react";

// Isometric plates share the same bevels and lighting across the three stages.
export function Module({ step }: { step: number }) {
  const id = useId();
  const fill = (name: string) => "url(#" + id + name + ")";
  function plate(y: number, blue: boolean, face = true) {
    return (
      <g transform={`translate(0 ${y})`}>
        <path
          d="M12 48v10q0 4 6 7l50 26q8 4 16 0l50-26q6-3 6-7V48Z"
          fill={fill(blue ? "edge" : "metal")}
          stroke={blue ? "#284be4" : "#b3c2d5"}
        />
        <path
          d="M18 42 68 16q8-4 16 0l50 26q12 6 0 12L84 80q-8 4-16 0L18 54q-12-6 0-12Z"
          fill={fill(blue ? "blue" : "white")}
          stroke={blue ? "#325bfc" : "#c3cddc"}
        />
        <path
          d="m16 52 52 27q8 4 16 0l52-27"
          fill="none"
          stroke="#fff"
          opacity=".8"
          strokeWidth="1.5"
        />
        {[26, 32, 38].map((x) => (
          <circle
            key={x}
            cx={x}
            cy={63 + (x - 26) * 0.51}
            r="1.55"
            fill={blue ? "#bcf5ff" : "#4469ff"}
          />
        ))}
        {face && step !== 1 && (
          <g transform="matrix(1.05 .54 -1.05 .54 76 19)">
            <rect
              x="3"
              y="3"
              width="48"
              height="48"
              rx="9"
              fill={step === 0 ? "#162039" : fill("blue")}
            />
            {step === 0 ? (
              <Terminal x={10} y={10} width={34} height={34} color="white" strokeWidth={2.2} />
            ) : (
              <Cog x={8} y={8} width={38} height={38} strokeWidth={2} color="white" />
            )}
          </g>
        )}
      </g>
    );
  }
  return (
    <svg viewBox="0 0 152 140" aria-hidden="true" className="module">
      <defs>
        <linearGradient id={id + "white"} x2=".7" y2="1">
          <stop stopColor="#f1f5ff" />
          <stop offset="1" stopColor="#fff" />
        </linearGradient>
        <linearGradient id={id + "blue"} x2=".85" y2="1">
          <stop stopColor="#90baff" />
          <stop offset=".45" stopColor="#537fff" />
          <stop offset="1" stopColor="#284cf7" />
        </linearGradient>
        <linearGradient id={id + "edge"}>
          <stop stopColor="#446dff" />
          <stop offset=".46" stopColor="#2950ee" />
          <stop offset=".5" stopColor="#567dff" />
          <stop offset=".54" stopColor="#213fdc" />
          <stop offset="1" stopColor="#1130b4" />
        </linearGradient>
        <linearGradient id={id + "metal"}>
          <stop stopColor="#d0d9eb" />
          <stop offset=".45" stopColor="#edf3fb" />
          <stop offset=".5" stopColor="#fff" />
          <stop offset=".56" stopColor="#c9d4e4" />
          <stop offset="1" stopColor="#afbdd5" />
        </linearGradient>
      </defs>
      {plate(34, false, false)}
      {plate(step === 1 ? 17 : 24, true, false)}
      {plate(step === 1 ? 0 : 14, step === 1)}
      {step === 1 && (
        <g
          transform="matrix(1 .52 -1 .52 76 22)"
          stroke="white"
          strokeWidth={4}
          strokeLinecap="round"
        >
          <path d="M12 15h26M12 25h26M12 35h26" />
        </g>
      )}
    </svg>
  );
}
