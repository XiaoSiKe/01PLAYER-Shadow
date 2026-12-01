
const paths = {
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15.5 15.5 22 22',
  comment: 'M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-8l-6 4v-4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z',
  history: 'M3 5h18M3 12h13M3 19h8',
  today: 'M3 10.5 12 3l9 7.5 M5.5 9v11h5v-6h3v6h5V9',
  workout: 'M3 10v4m3-7v10m3-12v14m0-7h6m0-7v14m3-12v10m3-7v4',
  growth: 'M4 20h16 M6 16v-4 M12 16V8 M18 16V4',
  friends:
    'M16 20v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2 M14 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M17 4a3.5 3.5 0 0 1 0 6.5 M18 14.3a4 4 0 0 1 3 3.7v2',
  me: 'M16 7.5a4 4 0 1 1-8 0 4 4 0 0 1 8 0 M4.5 20a7.5 6 0 0 1 15 0',
  write: 'M14.5 5.5 18 2l4 4-3.5 3.5 M18.5 9.5 9 19l-5 1 1-5 9.5-9.5 M3 22h18',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 6.5v6l3.5 2',
  book: 'M12 7c-2.5-2-6-2.5-9-1.5v13c3-1 6.5-.5 9 1.5 2.5-2 6-2.5 9-1.5v-13c-3-1-6.5-.5-9 1.5v13',
  heart:
    'M20 5.5c-2.3-2.2-5.7-1.7-8 1-2.3-2.7-5.7-3.2-8-1-2.2 2.1-2 5.4.2 8L12 21l7.8-7.5c2.2-2.6 2.4-5.9.2-8Z',
  energy: 'm13.5 2-9 12H11l-.5 8 9-13H13l.5-7Z',
  meal: 'M4 3v5a3 3 0 0 0 6 0V3 M7 3v18 M18 3c-3 2-4 5-4 10h4 M18 3v18',
  recovery: 'M20 14.4A8.7 8.7 0 0 1 9.6 4a8.5 8.5 0 1 0 10.4 10.4Z',
  leaf: 'M20 3C10 3 4 7 4 13a6.5 6.5 0 0 0 6.5 6.5C17 19.5 20 12 20 3Z M4 21l10-11',
  calendar:
    'M5 5h14a1 1 0 0 1 1 1v14H4V6a1 1 0 0 1 1-1Z M8 3v4 M16 3v4 M4 10h16 M8 14h3',
  key: 'M14.5 11a4.5 4.5 0 1 0-2.5-2.5L3 17.5V21h3.5v-2.5H9V16l5.5-5Z',
  bike: 'M9 16.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0 M22 16.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0 M5.5 16.5l4-8 4 8 3-8H9 M15 4.5h2l1.5 12 M7 6h4',
  branch:
    'M6 18v-6a4 4 0 0 1 4-4h7 M14 5l3 3-3 3 M6 6v2 M8 19a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
  chart: 'M3 4v16h18 M6.5 15l4.5-5 3 2.5 5.5-7',
  award:
    'M17.5 8.5a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0 M8.5 13 7 21l5-3 5 3-1.5-8',
  refresh: 'M20 5v5h-5 M4 19v-5h5 M5 9a7.5 7.5 0 0 1 12.7-3L20 9 M4 15l2.3 3A7.5 7.5 0 0 0 19 15',
  plus: 'M12 5v14 M5 12h14',
  'compose-add': 'M12 5.75v12.5 M5.75 12h12.5',
  'compose-send': 'M4.5 4.75 20 12 4.5 19.25 7.5 12 4.5 4.75Z M7.5 12H15',
  microphone: 'M9 6a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0z M5.5 11v1a6.5 6.5 0 0 0 13 0v-1 M12 18.5V22 M8.5 22h7',
  arrow: 'M4 12h15 M14 6l6 6-6 6',
  chevron: 'm9 5 7 7-7 7',
  back: 'm14 5-7 7 7 7',
  down: 'm5 9 7 7 7-7',
  flag: 'M5 21V4c4-3 8 3 14 0v9c-6 3-10-3-14 0',
  wallet: 'M4 7.5A2.5 2.5 0 0 1 6.5 5H17v3 M4 7.5V17a2.5 2.5 0 0 0 2.5 2.5H20V8H6.5A2.5 2.5 0 0 1 4 5.5 M16 13.75h.5',
  run: 'M14.5 6a1.75 1.75 0 1 0 0-3.5 1.75 1.75 0 0 0 0 3.5Z M6 12.5l3.2-3.6 4.3 1.2 2.2 3.4H19 M10.6 16l1.6-5.8 M7 21l3.6-5 3.4 2.6V22',
  shirt: 'M8.5 3.5 4 6.5l2 4 2-1.2V20h8V9.3l2 1.2 2-4-4.5-3c-.6 1.6-2 2.6-3.5 2.6s-2.9-1-3.5-2.6Z',
  check: 'm5 12.5 4.5 4.5L19 7.5',
  disk: 'M19 6c0 1.7-3.1 3-7 3S5 7.7 5 6s3.1-3 7-3 7 1.3 7 3Z M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6 M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3',
  settings:
    'M3 7h8m4 0h6M3 17h3m4 0h11 M15 7a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M10 17a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
};

// Module ids keep their original icon names; map the two without a line equivalent.
export const lineIcon = name => ({ chest: 'wallet', wardrobe: 'shirt' })[name] || name;

export function Icon({ name, size = 20 }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name === 'social' ? 'friends' : name] || paths.book} />
    </svg>
  );
}
