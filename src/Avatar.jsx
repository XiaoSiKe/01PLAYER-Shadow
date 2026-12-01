import { headwear, outfits, worn } from '../shared/wardrobe';

export const avatarChoices = {
  color: {
    '#879975': '鼠尾草绿',
    '#b86c58': '砖红',
    '#bc915c': '桂皮黄',
    '#627da4': '靛蓝',
    '#9c7f9c': '灰粉',
  },
  skin: {
    '#e5b894': '暖杏',
    '#ba8869': '浅棕',
    '#8f6048': '深棕',
    '#684339': '可可',
  },
  hair: {
    '#363e50': '墨黑',
    '#775437': '栗棕',
    '#b9a78a': '亚麻',
    '#8d6276': '莓紫',
  },
  hairstyle: { short: '短发', long: '长发', crop: '寸头' },
};

function grayTone(palette, input, fallback) {
  const color = typeof input === 'string' ? input.toLowerCase() : '';
  if (!Object.hasOwn(palette, color)) return fallback;
  const [r, g, b] = [1, 3, 5].map((i) =>
    Number.parseInt(color.slice(i, i + 2), 16),
  );
  const gray = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
  return 'rgb(' + [gray, gray, gray].join(',') + ')';
}

const hairlines = {
  short: 'M10 18v-3c0-5 3-9 9-9 6 0 10 4 10 10v3l-3-2-1-5c-2 3-7 5-12 5l-1 3z',
  long: 'M9 20v-4c0-6 4-10 10-10 7 0 11 5 11 11v12l-4-2V15c-2-1-4-2-6-5-1 3-4 5-7 6v10l-4 3z',
  crop: 'M10 17v-2c0-5 4-9 9-9s10 4 10 9v2l-3-3c-3-2-10-2-13 0z',
};

export default function Avatar({ appearance = {} }) {
  const coat = grayTone(avatarChoices.color, appearance.color, '#929292');
  const skin = grayTone(avatarChoices.skin, appearance.skin, '#bebebe');
  const hair = grayTone(avatarChoices.hair, appearance.hair, '#3d3d3d');
  const outfit = worn(outfits, appearance.outfit);
  const cap = worn(headwear, appearance.headwear);
  const style =
    typeof appearance.hairstyle === 'string' &&
    Object.hasOwn(hairlines, appearance.hairstyle)
      ? appearance.hairstyle
      : 'short';
  return (
    <svg
      className="avatar avatar-personal"
      aria-hidden="true"
      viewBox="0 0 40 40"
      fill="none"
      stroke="#202020"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {style === 'long' && (
        <path
          d="M9 17c0-7 4-11 10-11s11 4 11 11l1 13-8-4h-8l-7 4z"
          fill={hair}
        />
      )}
      <path d="M3 37c1-6 5-9 12-11h8c8 2 12 6 13 11z"
        fill={outfit === 'track' ? '#678c9b' : outfit === 'field' ? '#918369' : coat} />
      {outfit === 'track' && <g strokeWidth="1.2">
        <path d="m15 26 4.5 6 5-6M19.5 32v5" />
        <path d="m6.5 34 6-5m20 5-6-5" stroke="#f3eee4" strokeWidth="2" />
      </g>}
      {outfit === 'field' && <g fill="#caba94" strokeWidth="1">
        <path d="m11 28 3-1 1 10H9zM25 27l3 1 3 9h-7z" />
        <path d="M10 32h5v3h-5zM25 32h5v3h-5z" />
      </g>}
      <path d="M16 23h7v5l-3.5 3-4-3z" fill={skin} />
      <path
        d="M11.5 17c0-6 3-9 8-9 6 0 8.5 4 8.5 9v2c0 5-4 9-8.5 9-4.5 0-8-4-8-9z"
        fill={skin}
      />
      <path d={hairlines[style]} fill={hair} />
      {cap === 'visor' && <g strokeWidth="1">
        <path d="M10 14c1-6 4-9 10-9 5 0 9 3 10 8l-4 1-15 2z" fill="#769a98" />
        <path d="m10 13 18-1 5 2-7 2H11z" fill="#adccc2" />
      </g>}
      {cap === 'beanie' && <g strokeWidth="1">
        <path d="M9 14c0-7 3-11 10-11 7 0 11 4 12 11z" fill="#bf805e" />
        <path d="M9 12h22v5H9z" fill="#e1ab83" />
        <path d="M14 13v3m5-3v3m6-3v3" stroke="#a56f58" />
      </g>}
      <path d="M16 19h.5m6 0h.5m-5.5 4c1 .65 2.2.65 3.2 0" />
    </svg>
  );
}
