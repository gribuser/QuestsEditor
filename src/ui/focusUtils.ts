export function isStringEditingTarget(target: EventTarget | null): boolean {
  let el: HTMLElement | null = target instanceof HTMLElement ? target : null;
  if (!el || el === document.body || el === document.documentElement) {
    el = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  if (!el) {
    return false;
  }
  if (el.tagName === "TEXTAREA") {
    return true;
  }
  if (el.isContentEditable) {
    return true;
  }
  if (el.tagName === "INPUT") {
    const type = (el as HTMLInputElement).type.toLowerCase();
    return (
      type === "text" ||
      type === "" ||
      type === "search" ||
      type === "tel" ||
      type === "password" ||
      type === "number"
    );
  }
  return false;
}
