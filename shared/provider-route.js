export function providerPage(provider) {
  if (provider === 'whoop') return 'interconnect-whoop';
  if (provider === 'feishu') return 'interconnect-feishu';
  return null;
}
