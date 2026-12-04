import './pixel-icon.css';

// Each character is one square on a 16×16 canvas. A silhouette, midtone and
// highlight give each object a face that remains readable at mobile sizes.
const palettes = {
  coral: ['#492a32', '#ac4152', '#ed7881', '#ffc4ad'],
  amber: ['#513728', '#ad692e', '#efab47', '#ffe09a'],
  gold: ['#504023', '#a67c30', '#eabe56', '#fff2ae'],
  green: ['#243e39', '#3e7962', '#80b980', '#d4e8a7'],
  blue: ['#28374c', '#477596', '#82b6c4', '#d3e7e7'],
  violet: ['#3b3249', '#77618b', '#ad95ba', '#ead7dc'],
  slate: ['#2f3741', '#64727d', '#a1b1b5', '#e6eeec'],
};
const inks = 'xsml'; // outline, shadow, midtone, light
function sprite(palette, drawing) {
  const rows = drawing
    .trim()
    .split('\n')
    .map((row) => row.trim());
  const x0 = Math.floor((16 - Math.max(...rows.map((r) => r.length))) / 2);
  const y0 = Math.floor((16 - rows.length) / 2);
  const paths = ['', '', '', ''];
  for (const [y, row] of rows.entries()) {
    for (const match of row.matchAll(/([xsml])\1*/g)) {
      const length = match[0].length;
      const x = x0 + match.index;
      paths[inks.indexOf(match[1])] +=
        `M${x} ${y0 + y}h${length}v1h-${length}z`;
    }
  }
  return { colors: palettes[palette], paths };
}

const sprites = {
  lantern: sprite('amber', `
    ....xxxxx....
    ...xx...xx...
    ...x.....x...
    ..xxxxxxxxx..
    .xsssssssssx.
    ..xsmllmsx...
    ..xslllmsx...
    ..xsmlmmsx...
    ..xsmmmmsx...
    ..xssssssx...
    .xxxxxxxxxx..
  `),
  run: sprite('blue', `
    .......xxx.....
    ......xsllx....
    ..xx..xsmx.....
    .xllxxsmmx.....
    .xsmmmsxxmx....
    ..xmmss..xmx...
    ...xmmxx..xssx.
    ...xsmllxxxxsmx
    ..xssmlllmmmmmx
    .xssssmmmmsssss
    .xxxxxxxxxxxxxx
  `),
  heart: sprite(
    'coral',
    `
    ..xxx...xxx..
    .xllmx.xmmmx.
    xllmmmxmmsssx
    xlmmmmmmmsssx
    xmmmmmmlmsssx
    .xmmmmmmsssx.
    ..xmmmmsssx..
    ...xmmsssx...
    ....xsssx....
    .....xsx.....
    ......x......
  `,
  ),
  energy: sprite(
    'gold',
    `
    ......xxxxx.
    .....xllmx..
    ....xllmx...
    ...xllmx....
    ..xllmxxxxx.
    .xllmmmmsx..
    xllmmmmsx...
    xxxxxmsx....
    ....xmx.....
    ...xmx......
    ..xmx.......
    ..xx........
  `,
  ),
  meal: sprite(
    'amber',
    `
    ...x....x...
    ..xlx..xlx..
    ...x....x...
    ............
    ...xxxxxx...
    ..xlllmlmx..
    .xlmlmllmmx.
    xxxxxxxxxxxx
    xllmmmmmmmsx
    .xmmmmmmssx.
    ..xmmmmssx.
    ...xssssx...
    ...xxxxxx...
  `,
  ),
  recovery: sprite(
    'blue',
    `
    ....xxxx.....
    ..xxmmx......
    .xllmx.......
    .xlmmx.......
    xllmmx.....x.
    xllmmx....xlx
    xlmmmmx....x.
    xlmmmsmxx....
    .xmmssmmmxxxx
    .xmmmssssssx.
    ..xxmssssxx..
    ....xxxxx....
  `,
  ),
  workout: sprite(
    'blue',
    `
    ...xx....xx...
    ..xlmx..xlmx..
    .xxlmx..xlmxx.
    xmslmx..xlmmsx
    xmslmxxxxmlmsx
    xmslmllllmlmsx
    xmslmssssmlmsx
    xmslmx..xlmmsx
    .xxlmx..xlmxx.
    ..xsxx..xsxx..
    ...xx....xx...
  `,
  ),

  leaf: sprite(
    'green',
    `
    ......xxxxxx.
    ....xxlmmmsx.
    ...xlllmmmsx.
    ..xllmmlmmsx.
    .xllmmlmmsx..
    .xlmslmmssx..
    .xlmlmmssx...
    ..xlmssxx....
    ..xsxxx......
    .xsx.........
    xx...........
  `,
  ),
  write: sprite(
    'coral',
    `
    ..xxxxxxxxx...
    .xmmllllllsx..
    .xmmlllsslsx..
    .xmmlsslllsx..
    .xmmllllllsx..
    .xmmlllsslsx..
    .xmmlsslllsx..
    .xmmllllllsx..
    .xmmlllmmmsx..
    .xmmlllmxmsx..
    .xsssssxmxxx..
    ..xxxxxx..x...
  `,
  ),
  flag: sprite(
    'coral',
    `
    .xx..........
    xllxxxxxx....
    .xsxllmmxxx..
    .xsxlmmsmmmx.
    .xsxlmmsmsx..
    .xsxlmmsmx...
    .xsxllmmsmx..
    .xsxxxxmsmmx.
    .xsx..xxxxxx.
    .xsx.........
    .xsx.........
    xsssxx.......
    xxxxxx.......
  `,
  ),
  book: sprite(
    'blue',
    `
    ..xxx....xxx..
    .xlllxxxxlllx.
    xllmllxxllmllx
    xlllmllxlllmlx
    xllmlllxllmllx
    xlllmllxlllmlx
    xllmlllxllmllx
    xllllllxlllllx
    xsxxxllxllxxsx
    xssssxxmxxsssx
    .xxxxsxxsxxxx.
    .....xxxx.....
  `,
  ),
  growth: sprite(
    'green',
    `
    .........xxxx
    ........xlmsx
    .......xlmsx.
    .xxxx..xmsx..
    xllmmx.xsx...
    .xmmsxxsx....
    ..xxmsxsx....
    ....xxlsx....
    ......xsx....
    ..xxxxxxxxx..
    ..xllmmmmsx..
    ...xmmmmsx..
    ...xsssssx..
    ....xxxxx....
  `,
  ),
  branch: sprite(
    'amber',
    `
    .....xx......
    ....xlmxxxx..
    ...xlllmmmsx.
    ....xmmxxxx..
    .....xx......
    .....xsx.....
    .xxxxxsxxxx..
    xllmmmmmmmsx.
    .xxxxxxmsxxx.
    .....xsx.....
    .....xsx.....
    ....xsssx....
    ....xxxxx....
  `,
  ),
  chart: sprite(
    'blue',
    `
    ........xxx..
    ........xlmx.
    .....xx.xlmx.
    ....xlmx.xmx.
    .xx.xlmx.xmx.
    xlmx.xmx.xmx.
    xlmx.xmx.xmx.
    xmsx.xsx.xsx.
    xmsx.xsx.xsx.
    xxxxxxxxxxxxx
    xsssssssssssx
    xxxxxxxxxxxxx
  `,
  ),
  clock: sprite(
    'blue',
    `
    ....xxxxx....
    ..xxmmmmsxx..
    .xmllllllmsx.
    .xmlllxllmsx.
    xmllllxllllsx
    xmllllxllllsx
    xmllllxxlllsx
    xmllllllxllsx
    .xmllllllmsx.
    .xmsllllmssx.
    ..xxsssssxx.
    ....xxxxx....
  `,
  ),
  disk: sprite(
    'violet',
    `
    .xxxxxxxxxxx.
    xmsxlllllxsx.
    xmsxllxxlxsx.
    xmsxllxxlxsx.
    xmsxxxxxxxsx.
    xmmmmmmmmmsx.
    xmmxxxxxxmsx.
    xmxllllllxsx.
    xmxllssllxsx.
    xmxllllllxsx.
    xmxllssllxsx.
    xsxllllllxsx.
    .xxxxxxxxxxx.
  `,
  ),
  award: sprite(
    'gold',
    `
    ....xxxxx....
    ..xxmmmmmxx..
    .xmlllllmmsx.
    .xllmmlmmmsx.
    xlllmmllmmmsx
    xllmlllllmmsx
    .xmlmmlmmmsx.
    .xmmmlmmsmsx.
    ..xxmssssxx..
    ...xmmxxmsx..
    ..xmmx..xmsx.
    ..xmx....xsx.
    ..xx......xx.
  `,
  ),
  trophy: sprite(
    'gold',
    `
    ...xxxxxxxx...
    xxxxlllmmmxxx.
    xlxxlllmmmxslx
    xssxllmmmmsmsx
    .xssxmmmmsxsx.
    ..xxxxmmsxxx..
    .....xmsx.....
    ......xx......
    .....xlmx.....
    .....xmsx.....
    ...xxllmsxx...
    ..xmmmmmmmsx..
    ..xxxxxxxxxx..
  `,
  ),
  star: sprite(
    'gold',
    `
    ......x......
    .....xlx.....
    .....xlx.....
    ....xllmx....
    xxxxllmmxxxxx
    .xllllmmmmmx.
    ..xllmmmmmx..
    ...xmmmmsx..
    ..xmmmmsmsx..
    ..xmmxxmmsx..
    .xmsx..xmsx..
    .xxx....xxx..
  `,
  ),
  compass: sprite(
    'blue',
    `
    .....xxx.....
    ....xllmx....
    ...xxxxxxx...
    ..xmllmmmsx..
    .xmlllllmsmx.
    xmlllllmsllsx
    xmllllmslllsx
    xmlllsmllllsx
    .xmlsmllllmx.
    ..xmlmmmmsx..
    ...xxsssxx...
    .....xxx.....
  `,
  ),
  bell: sprite(
    'gold',
    `
    ......xx......
    .....xlmx.....
    ....xxxxxx....
    ...xllllmsx...
    ..xllmmmmssx..
    ..xlmmmmmssx..
    ..xlmmmmmssx..
    .xllmmmmmsssx.
    xlmmmmmmmmmssx
    xxxxxxxxxxxxxx
    .....xmsx.....
    ......xx......
  `,
  ),
  ticket: sprite(
    'amber',
    `
    ..xxxxxxxxxx..
    .xllllllslmsx.
    xlllllllsllmsx
    xllssslllllmsx
    .xllllllsllmx.
    ..xlllllsllx..
    .xllsssllllmx.
    xlllllllsllmsx
    xmmmmmmmsmmmsx
    .xssssssmsssx.
    ..xxxxxxxxxx..
  `,
  ),
  plane: sprite(
    'blue',
    `
    ............xx
    .........xxxlx
    ......xxxlllsx
    ...xxxlllmlmsx
    xxxlllmmlmmmsx
    .xlllmlmmmmsx.
    ..xxmlmmmsmsx.
    ....xllmsmsx..
    ....xlxsmsmx..
    ....xxx.smsx..
    ....xx...xsx..
    ....x.....xx..
  `,
  ),
  map: sprite(
    'green',
    `
    ...xx....xx...
    .xxllx..xllxx.
    xlllmsxxmlllsx
    xlsllsmmlmlmsx
    xllslsmlmlllsx
    xlsllsmlllslsx
    xlllmsmsllslsx
    xllmlslmmlsssx
    xllmlsmmmlslsx
    xllmlsmlmlllsx
    xxlmmsxxllllsx
    ..xxmx..xxlsxx
    ....x.....xx..
  `,
  ),
  chest: sprite(
    'amber',
    `
    ...xxxxxxxx...
    ..xllmmmsmsx..
    .xlllmmmsmmsx.
    xlllxmmmmxmmsx
    xlllxmmmmxmmsx
    xxxxssssssxxxx
    xmmxmxllxmxmsx
    xmmxmxlsxmxmsx
    xmmxmxxxxmxmsx
    xmmxmmmmmmxmsx
    xssxssssssxssx
    .xxxxxxxxxxxx.
  `,
  ),
  bike: sprite(
    'green',
    `
    ........xxxx...
    ...xxx.....x...
    ....xs..xxxmx..
    ....xmxx..xmx..
    ..xxsx.xmmxsxx.
    .xmmsx.xmmxmmsx
    xs..xmsxx.x..sx
    xs..xsmsx.x..sx
    xs..xs....x..sx
    .xssx......xssx
    ..xx........xx.
  `,
  ),
  ebike: sprite(
    'blue',
    `
    ..........xxx..
    ...xxxx.....x..
    ...xssx...xsx..
    .xxxmmxxxxmsx..
    .xllmmmmslmsx..
    ..xmxxlmsmmsxx.
    .xsmsxlmsxxmmsx
    xs..xmsmsxx..sx
    xs..xs....x..sx
    .xssx......xssx
    ..xx........xx.
  `,
  ),
  moto: sprite(
    'coral',
    `
    ..........xxx..
    ....xxx..xmsx..
    .xxxsssxxmmsxx.
    xllmxxsssmmmlx.
    .xmmmmmmmsxssx.
    ..xxmsssmsxxms.
    .xlmxmmmmsxlmx.
    xs..xsssssx.sx
    xs..xs....x..sx
    .xssx......xssx
    ..xx........xx.
  `,
  ),
  scooter: sprite(
    'green',
    `
    .........xxxx..
    ...........xs..
    ...........xs..
    ..........xsx..
    ..........xsx..
    ..........xsx..
    ..........xsx..
    .........xsx...
    ..xx.....xsxxx.
    .xllxxxxxsxlmsx
    .xmsmmmmssxsssx
    ..xxxssssx.xxx.
    .....xxxx......
  `,
  ),
  board: sprite(
    'violet',
    `
    ...........xxx.
    ..........xllmx
    ........xxllmx.
    ......xxllmsx..
    ....xxllmsxx...
    ..xxllmsxx..xx.
    .xllmsxx...xxx.
    xllsxx...xxx...
    .xxx...........
    ...xxx.........
    ..xxx..........
  `,
  ),
  car: sprite(
    'blue',
    `
    .....xxxxx.....
    ....xlmllmx....
    ...xlmmsllmx...
    ..xlmmsmssllx..
    .xmmmmmmmmmmsx.
    xlmllllllllllsx
    xllmxxxxxxxxlsx
    xmsxssmmmssxssx
    .xxxxxxxxxxxxx.
    .xssx.....xssx.
    ..xx.......xx..
  `,
  ),
  vehicle: sprite(
    'gold',
    `
    ..xxxx..........
    .xllmmx.........
    xllxxmsx........
    xlx..xmx........
    xlx..xlxxxxxxxx.
    xlmxxmllllllllmx
    .xllmmssssssmmsx
    ..xxxx...xmx.xmx
    .........xxx.xxx
  `,
  ),
};

export function PixelIcon({ name, size = 24 }) {
  if (name === 'calendar') return <svg className="pixel-icon" width={size} height={size} viewBox="0 0 24 24" data-pixel="calendar" aria-hidden="true">
    <use href={import.meta.env.BASE_URL + 'brand/calendar-41.svg#day-one'}/>
  </svg>;
  const key = Object.hasOwn(sprites, name) ? name : 'compass';
  const { colors, paths } = sprites[key];
  return (
    <svg
      className="pixel-icon"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      data-pixel={key}
      shapeRendering="crispEdges"
      aria-hidden="true"
      focusable="false"
    >
      {paths.map((d, i) => d && <path key={i} d={d} fill={colors[i]} />)}
    </svg>
  );
}
