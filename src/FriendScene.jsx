import { useId } from 'react';
import './FriendScene.css';

function ScreenPortrait({ cap }) {
  // Each screen has its own four-shade LCD palette. The portraits face inward.
  return cap ? (
    <g transform="translate(12 10)">
      <path
        fill="var(--lcd-ink)"
        d="M4 0h6v1h2v3h3v2h-2v3h1v1h-2v2h-2v1h2v1h2v3H0v-3h2v-2h3v-1H3V9H2V6H1V3h1V1h2z"
      />
      <path
        fill="var(--lcd-mid)"
        d="M3 2h2V1h5v1h1v2H3zm0 4h3v3H4V8H3zm0 8h2v-1h2v2h3v-2h1v2h2v2H2v-2h1z"
      />
      <path
        fill="var(--lcd-light)"
        d="M5 2h4v1H5zm2 4h5v2h-1v1h2v1h-2v1H7V9H6V8H5V7h2z"
      />
      <path fill="var(--lcd-ink)" d="M10 6h1v2h-1zm-6-2h10v1H4z" />
      <path fill="var(--lcd-base)" d="M6 12h3v1H6zm-2 3h2v1H4z" />
    </g>
  ) : (
    <g transform="translate(27 9) scale(-1 1)">
      <path
        fill="var(--lcd-ink)"
        d="M5 0h4v1h2v1h2v4h-1v3h1v1h-1v2h-2v1h2v1h2v1h1v3H0v-3h2v-1h2v-2H2v1H0V8h1V4h2V2h2z"
      />
      <path
        fill="var(--lcd-mid)"
        d="M5 2h1V1h3v1h2v1h1v2h-2V4H8v1H6v1H4v2H3v3H1V9h1V5h2V3h1zm0 12h2v1h3v-1h1v1h2v2H3v-2h2z"
      />
      <path
        fill="var(--lcd-light)"
        d="M8 5h2v1h2v2h-1v1h1v1h-1v1H7v-1H6V9H5V8H4V7h2v1h1V6h1z"
      />
      <path fill="var(--lcd-ink)" d="M10 6h1v2h-1z" />
      <path fill="var(--lcd-base)" d="M6 12h3v1H6zm-1 3h2v1H5z" />
    </g>
  );
}

function Handheld({ x, y, cap, dots }) {
  return (
    <g
      transform={`translate(${x} ${y})`}
      className={cap ? 'friend-scene__chalk' : 'friend-scene__carbon'}
    >
      {/* The lower outside corner takes three steps into the battery cover. */}
      <path
        fill="var(--case-outline)"
        d="M3 0h32v1h3v2h2v40h-1v4h-2v3h-3v2h-4v1H3v-1H1v-2H0V3h1V1h2z"
      />
      <path
        fill="var(--case-side)"
        d="M3 1h32v1h3v2h1v38h-1v4h-2v3h-3v2h-4v1H4v-2H2V4h1z"
      />
      <path fill="var(--case-face)" d="M4 2h31v1h2v39h-1v4h-2v2h-3v2H3V4h1z" />
      <path fill="var(--case-highlight)" d="M4 2h29v1H4zM2 5h1v38H2z" />
      <path fill="var(--bezel)" d="M6 5h26v1h3v18h-1v3h-2v2H6v-1H4V7h2z" />
      <path fill="var(--bezel-shine)" d="M6 5h26v1H6zM4 7h1v17H4z" />
      <path fill="var(--lcd-base)" d="M8 8h23v19H8z" />
      <path fill={`url(#${dots})`} d="M8 8h23v19H8z" />
      <path
        fill="var(--lcd-mid)"
        opacity=".64"
        d="M8 23h2v-2h2v2h2v2h12v-1h2v-3h1v1h2v5H8z"
      />
      <ScreenPortrait cap={cap} />
      <path fill="var(--lcd-mid)" d="M8 8h23v1H9v17H8z" />
      <path fill="var(--case-led)" d="M5 12h2v2H5z" />
      <path fill="var(--bezel)" d="M8 32h4v3h3v4h-3v3H8v-3H5v-4h3z" />
      <path fill="var(--controls)" d="M9 33h2v3h3v2h-3v3H9v-3H6v-2h3z" />
      <path fill="var(--control-shine)" d="M9 33h2v1H9zm-3 3h3v1H6z" />
      <path
        fill="var(--bezel)"
        d="M29 31h3v1h1v3h-1v1h-3v-1h-1v-3h1zm-6 5h3v1h1v3h-1v1h-3v-1h-1v-3h1z"
      />
      <path
        fill="var(--case-button)"
        d="M29 32h3v2h-1v1h-2zm-6 5h3v2h-1v1h-2z"
      />
      <path fill="var(--case-led)" d="M29 32h1v1h-1zm-6 5h1v1h-1z" />
      <path
        fill="var(--case-side)"
        d="M12 45h4v1h-4zm6-1h4v1h-4zm8 3h2v1h-2zm2-2h2v1h-2zm2-2h2v1h-2zm2-2h2v1h-2z"
      />
      <path fill="var(--case-highlight)" d="M12 46h4v1h-4zm6-1h4v1h-4z" />
    </g>
  );
}

export default function FriendScene() {
  const dots = useId();
  return (
    <svg
      className="friend-scene"
      viewBox="0 0 148 76"
      width="148"
      height="76"
      shapeRendering="crispEdges"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <pattern id={dots} width="2" height="2" patternUnits="userSpaceOnUse">
          <path fill="var(--scene-dot)" opacity=".28" d="M0 0h1v1H0z" />
        </pattern>
      </defs>
      <g fill="var(--scene-ground)">
        <path d="M18 62h32v1H18zm7 2h22v1H25zm-11-2h2v1h-2zm77 7h36v1H91zm6 2h24v1H97zm33-2h2v1h-2z" />
      </g>
      {/* A single stepped cable ends in two plugs; the light strand traces its route. */}
      <g fill="none" strokeLinejoin="miter">
        <path
          d="M58 39h6v2h3v4h2v10h2v5h3v2h7v-2h3v-4h2v-9h2v-3h4"
          stroke="var(--scene-wire)"
          strokeWidth="3"
        />
        <path
          d="M58 38h6v2h3v4h2v10h2v5h3m7 2h2v-2h2v-4h1v-9h2v-3h4"
          stroke="var(--scene-wire-shine)"
        />
      </g>
      <Handheld x={18} y={7} cap dots={dots} />
      <Handheld x={89} y={14} dots={dots} />
      <g fill="var(--scene-plug)">
        <path d="M55 35h4v1h3v6h-3v1h-4zM87 40h5v8h-5v-1h-3v-5h3z" />
      </g>
      <path
        fill="var(--scene-wire-shine)"
        d="M56 36h2v5h-2zm3 2h2v1h-2zm29 3h2v5h-2zm-3 2h2v1h-2z"
      />
      {/* A two-tone heart over the link marks the moment the handhelds connect. */}
      <g transform="translate(67 17)">
        <path
          fill="var(--scene-signal-rim)"
          d="M1 0h3v1h1V0h3v1h1v3H8v1H7v1H6v1H5v1H4V7H3V6H2V5H1V4H0V1h1z"
        />
        <path
          fill="var(--scene-signal)"
          d="M1 1h3v1h1V1h3v3H7v1H6v1H5v1H4V6H3V5H2V4H1z"
        />
        <path fill="var(--scene-signal-glint)" d="M2 1h1v1H2z" />
      </g>
      <path
        fill="var(--scene-spark)"
        d="M63 13h1v2h2v1h-2v2h-1v-2h-2v-1h2zm18 9h2v1h-2zm-3 5h1v2h-1z"
      />
    </svg>
  );
}
