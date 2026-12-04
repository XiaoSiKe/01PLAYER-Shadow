// Read-only compatibility for avatars saved before the wardrobe was retired.
export const outfits = Object.freeze({ everyday: '日常圆领', track: '田径夹克', field: '野外背心' });
export const headwear = Object.freeze({ none: '不戴帽子', visor: '运动遮阳帽', beanie: '针织帽' });

export function worn(choices, value) {
  return typeof value === 'string' && Object.hasOwn(choices, value)
    ? value : Object.keys(choices)[0];
}
