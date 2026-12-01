// Use the same visible choices as a player. The list may be anchored outside
// the form or dialog so it can stay on screen.
export async function choose(trigger, name) {
  if (await trigger.evaluate(element => {
    if (element.tagName !== 'SELECT') return false;
    element.focus();
    return true;
  })) {
    await trigger.selectOption({ label: name });
    return;
  }
  await trigger.click();
  const menu = trigger.page().getByRole('listbox');
  await menu.getByRole('option', { name, exact: true }).click();
  await menu.waitFor({ state: 'hidden' });
}
