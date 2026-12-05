
const paths = {
  info: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 11v6 M12 7h.01',
  mail: 'M3 5h18v14H3z M3 6l9 7 9-7',
  download: 'M12 3v12 M7 10l5 5 5-5 M4 16v4h16v-4',
  invite: 'M15 19v-1c0-3-2-4.5-6-4.5S3 15 3 18v1 M12.5 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0 M19 8v6 M16 11h6',
  logout: 'M10 4H5v16h5 M10 12h11 M17 8l4 4-4 4',
  'vital-sleep': 'M18.8 15.6A7.8 7.8 0 0 1 8.4 5.2a7.8 7.8 0 1 0 10.4 10.4Z M17.5 3.5v4 M15.5 5.5h4',
  'vital-mood': 'M20.25 12a8.25 8.25 0 1 1-16.5 0 8.25 8.25 0 0 1 16.5 0 M8.2 9.5v.8 M15.8 9.5v.8 M8.4 14.2a4.2 4.2 0 0 0 7.2 0',
  'vital-heart': 'M12 20.2 4.5 13a5.1 5.1 0 0 1 7.5-6.9 5.1 5.1 0 0 1 7.5 6.9L12 20.2Z M6.7 11.5h2.6l1.4-2.2 2.2 5.1 1.5-2.9h2.9',
  'vital-steps': 'M8.2 3.5c1.6.3 2.1 2.2 1.7 4.1l-.8 3.1-4.2-1 .7-3.1c.5-2 1.1-3.4 2.6-3.1Z M4.5 12.3l4.1 1-.5 2-4.1-1 .5-2Z M16.7 8.3c1.5-.3 2.3 1.1 2.7 3.1l.7 3.1-4.2 1-.7-3.1c-.5-1.9-.1-3.8 1.5-4.1Z M16.4 18.1l4.1-1 .5 2-4.1 1-.5-2Z',
  'personal-focus': 'M9.3 3h5.4 M12 3v2.5 M17.7 6.7l1.5-1.5 M19.5 13.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0 M12 9.5v4.3l2.6 1.5',
  'personal-mainline': 'M5 20.5V4 M5 4c4-2.5 8 2.5 14 0v9c-6 2.5-10-2.5-14 0 M5 20.5h5',
  'personal-life': 'M12 20.5v-8 M12 15.5C6.8 15.5 4 12.9 4 7c5.2 0 8 2.6 8 8.5Z M12 12.5C12 7.2 14.8 4 20 4c0 5.3-2.8 8.5-8 8.5Z',
  'personal-connections': 'M9.5 14.5l5-5 M9.5 7.5l2-2a5 5 0 0 1 7.1 7.1l-2 2 M14.5 16.5l-2 2a5 5 0 0 1-7.1-7.1l2-2',
  award: 'M16.5 8a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0 M8.5 12l-2 9 5.5-3 5.5 3-2-9',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15.5 15.5 22 22',
  history: 'M3 5h18M3 12h13M3 19h8',
  'new-chat': 'M7 3.5h10a4 4 0 0 1 4 4v7a4 4 0 0 1-4 4H9l-5.5 3v-4.8A4 4 0 0 1 3 14.5v-7a4 4 0 0 1 4-4Z M12 7.5v7 M8.5 11h7',
  today: 'M3 10.5 12 3l9 7.5 M5.5 9v11h5v-6h3v6h5V9',
  workout: 'M3 10v4m3-7v10m3-12v14m0-7h6m0-7v14m3-12v10m3-7v4',
  growth: 'M4 20h16 M6 16v-4 M12 16V8 M18 16V4',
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
  key: 'M14.5 11a4.5 4.5 0 1 0-2.5-2.5L3 17.5V21h3.5v-2.5H9V16l5.5-5Z',
  bike: 'M9 16.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0 M22 16.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0 M5.5 16.5l4-8 4 8 3-8H9 M15 4.5h2l1.5 12 M7 6h4',
  branch:
    'M6 18v-6a4 4 0 0 1 4-4h7 M14 5l3 3-3 3 M6 6v2 M8 19a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
  chart: 'M3 4v16h18 M6.5 15l4.5-5 3 2.5 5.5-7',
  refresh: 'M20 5v5h-5 M4 19v-5h5 M5 9a7.5 7.5 0 0 1 12.7-3L20 9 M4 15l2.3 3A7.5 7.5 0 0 0 19 15',
  plus: 'M12 5v14 M5 12h14',
  'compose-add': 'M12 5.75v12.5 M5.75 12h12.5',
  'compose-send': 'M4.5 4.75 20 12 4.5 19.25 7.5 12 4.5 4.75Z M7.5 12H15',
  microphone: 'M9 6a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0z M5.5 11v1a6.5 6.5 0 0 0 13 0v-1 M12 18.5V22 M8.5 22h7',
  'shadow-voice': 'M5 11.5v.6a7 7 0 0 0 14 0v-.6M12 19.1v2.4M8.5 21.5h7',
  'daily-report-settings': 'M7 20H5a2 2 0 0 1-2-2V3h14v4 M6 7h6 M6 11h2',
  'manage-list': 'M8 7h12M8 17h12 M3 7h.5M3 17h.5',
  pin: 'm14 3 7 7-2.8.7-3.7 4.9.3 2.8-3-1.4-4.8-4.8-1.4-3 2.8.3 4.9-3.7z M9.5 14.5 3 21',
  trash: 'M4 6h16 M9 6V3.5h6V6 M6.5 6l.8 14h9.4l.8-14 M10 9.5v7 M14 9.5v7',
  gear: 'm9.6 3 .6-1h3.6l.6 1 .3 1.8 1.5.9 1.8-.7 1.1.2 1.8 3.1-.4 1.1-1.4 1.2v1.8l1.4 1.2.4 1.1-1.8 3.1-1.1.2-1.8-.7-1.5.9-.3 1.8-.6 1h-3.6l-.6-1-.3-1.8-1.5-.9-1.8.7-1.1-.2-1.8-3.1.4-1.1 1.4-1.2v-1.8L3.5 9.4l-.4-1.1 1.8-3.1L6 5l1.8.7 1.5-.9z M15.2 11.5a3.2 3.2 0 1 1-6.4 0 3.2 3.2 0 0 1 6.4 0',
  arrow: 'M4 12h15 M14 6l6 6-6 6',
  chevron: 'm9 5 7 7-7 7',
  back: 'm14 5-7 7 7 7',
  close: 'm6 6 12 12 M18 6 6 18',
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

// Keep the legacy chest module icon mapped to its line equivalent.
export const lineIcon = name => ({ chest: 'wallet' })[name] || name;

export function Icon({ name, size = 20 }) {
  if (name === 'mcp') return <span aria-hidden="true" className="mcp-symbol" style={{width:size,height:size}}/>;
  if (name === 'calendar') return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24">
    <use href={import.meta.env.BASE_URL + 'brand/calendar-41.svg#day-one'}/>
  </svg>;
  const voice = name === 'shadow-voice';
  const personal = name.startsWith('personal-') || name.startsWith('vital-');
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={voice ? 1.7 : personal ? 1.8 : 1.65}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {voice && <path fill="currentColor" stroke="none" d="M8 6.6A3.8 3.8 0 0 1 11.8 2.8h4.6l-3.1 3h2.5v6.3a3.9 3.9 0 0 1-7.8 0z" />}
      <path d={paths[name] || paths.book} />
      {name === 'daily-report-settings' && <path d={paths.gear} transform="translate(6.9 6.95) scale(.76)" strokeWidth={2.15} />}
    </svg>
  );
}
