import { useEffect, useState } from 'react';
import ShadowWordmark from '@official/components/ShadowWordmark';
import playerLogo from '../public/brand/01player.svg?inline';
import flagMotto from './assets/flag-motto.svg?inline';
import './brand-intro.css';

const playedKey = '01player-shadow-intro';
const durationMs = 1780;

export default function BrandIntro() {
  const [visible, setVisible] = useState(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
    try { return !sessionStorage.getItem(playedKey); }
    catch { return true; }
  });

  useEffect(() => {
    if (!visible) return;
    try { sessionStorage.setItem(playedKey, '1'); } catch { /* Storage is optional. */ }
    const finish = () => setVisible(false);
    // Also release the overlay if the browser cancels the CSS animation.
    const timer = window.setTimeout(finish, durationMs + 250);
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onPreferenceChange = () => { if (preference.matches) finish(); };
    preference.addEventListener('change', onPreferenceChange);
    window.addEventListener('pointerdown', finish, true);
    window.addEventListener('keydown', finish, true);
    return () => {
      window.clearTimeout(timer);
      preference.removeEventListener('change', onPreferenceChange);
      window.removeEventListener('pointerdown', finish, true);
      window.removeEventListener('keydown', finish, true);
    };
  }, [visible]);

  if (!visible) return null;
  return (
    <div className="brand-intro" aria-hidden="true" style={{ '--intro-time': `${durationMs}ms` }} onAnimationEnd={event => {
      if (event.target === event.currentTarget && event.animationName === 'intro-exit') setVisible(false);
    }}>
      <div className="brand-intro-marks">
        <img className="brand-intro-player" src={playerLogo} alt="" width="1602" height="560" draggable="false" />
        <div className="brand-intro-type">
          <ShadowWordmark className="brand-intro-echo brand-intro-echo--upper" aria-hidden="true" />
          <ShadowWordmark className="brand-intro-echo brand-intro-echo--lower" aria-hidden="true" />
          <ShadowWordmark className="brand-intro-shadow" aria-hidden="true" />
        </div>
        <img className="brand-intro-motto" src={flagMotto} width="484" height="75" draggable="false"
          alt="让一切，从此刻发生！ Let it all happen, starting now!" />
      </div>
    </div>
  );
}
