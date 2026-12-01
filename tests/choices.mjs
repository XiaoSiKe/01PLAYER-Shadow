// Use the same visible choices as a player. The list may be anchored outside
// the form or dialog so it can stay on screen.
export async function choose(trigger, name) {
  if (await trigger.evaluate(element => {
    if (element.tagName !== 'SELECT') return false;
    element.focus();
    return true;
  })) {
    try {
      await trigger.selectOption({ label: name });
      return;
    } catch (error) {
      // Playwright resolves the locator again for its next action. Enhancement
      // may have completed between the two protocol calls; use the visible
      // replacement, while preserving every other selection failure.
      if (!/not a <select>|detached/i.test(error.message) ||
          await trigger.evaluate(element => element.tagName !== 'BUTTON')) throw error;
    }
  }
  await trigger.click();
  const menu = trigger.page().getByRole('listbox');
  await menu.getByRole('option', { name, exact: true }).click();
  await menu.waitFor({ state: 'hidden' });
}
