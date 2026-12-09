import React, { useEffect, useState } from 'react';
import Svg, { Circle, Path } from 'react-native-svg';
import { QuinckleColors } from '../../constants/Colors';
import { playSuccessTing } from '../../services/sound';

/** Green disc whose tick draws itself in, with a ting. */
export function SuccessTick({ size = 84, delay = 250 }: { size?: number; delay?: number }) {
  const [drawn, setDrawn] = useState(0);
  useEffect(() => {
    let frame = 0;
    const begin = Date.now() + delay;
    const step = () => {
      const t = Math.min(1, Math.max(0, (Date.now() - begin) / 450));
      setDrawn(1 - Math.pow(1 - t, 3));
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    const ting = setTimeout(playSuccessTing, delay);
    return () => { cancelAnimationFrame(frame); clearTimeout(ting); };
  }, [delay]);
  return (
    <Svg width={size} height={size} viewBox="0 0 76 76">
      <Circle cx={38} cy={38} r={38} fill={QuinckleColors.success} />
      {drawn > 0 && (
        <Path
          d="M23 39.5l10.5 10.5L54 28" fill="none" stroke="#fff" strokeWidth={5} strokeLinecap="round" strokeLinejoin="round"
          strokeDasharray="48 48" strokeDashoffset={48 * (1 - drawn)}
        />
      )}
    </Svg>
  );
}
