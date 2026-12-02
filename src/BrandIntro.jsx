import { useEffect, useState } from 'react';
import ShadowWordmark from '@official/components/ShadowWordmark';
import playerLogo from '../public/brand/01player.svg?inline';
import './brand-intro.css';

const playedKey = '01player-shadow-intro';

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
    const timer = window.setTimeout(finish, 950);
    window.addEventListener('pointerdown', finish, true);
    window.addEventListener('keydown', finish, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointerdown', finish, true);
      window.removeEventListener('keydown', finish, true);
    };
  }, [visible]);

  if (!visible) return null;
  return (
    <div className="brand-intro" aria-hidden="true" onAnimationEnd={event => {
      if (event.target === event.currentTarget && event.animationName === 'intro-exit') setVisible(false);
    }}>
      <div className="brand-intro-trails" />
      <div className="brand-intro-marks">
        <img className="brand-intro-player" src={playerLogo} alt="" width="1602" height="560" draggable="false" />
        <ShadowWordmark className="brand-intro-shadow" aria-hidden="true" />
      </div>
    </div>
  );
}
