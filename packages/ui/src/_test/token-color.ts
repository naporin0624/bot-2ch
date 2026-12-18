/** Resolves a colour token (`--colors-accent-base`) to the `rgb()` form getComputedStyle reports. */
export const tokenColor = (variable: string): string => {
  const probe = document.createElement('span');
  probe.style.color = getComputedStyle(document.documentElement).getPropertyValue(variable).trim();
  document.body.append(probe);
  const resolved = getComputedStyle(probe).color;
  probe.remove();
  return resolved;
};
