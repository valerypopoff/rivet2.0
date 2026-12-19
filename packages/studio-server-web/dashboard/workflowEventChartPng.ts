// Copy only the chart's layout and paint styles. Inlining the entire dashboard theme
// on every element makes even a few dozen ranked rows expensive to serialize.
const chartStyles = `
  display position inset top right bottom left box-sizing width height min-width max-width min-height max-height
  padding margin border border-radius background-color box-shadow overflow transform opacity visibility
  grid-template-columns grid-column grid-row gap flex flex-direction flex-wrap align-items justify-content
  font-family font-size font-weight font-style font-variant-numeric line-height letter-spacing color text-align
  white-space overflow-wrap text-overflow text-rendering vertical-align appearance fill stroke --grey-light --grey-lightest
`
  .trim()
  .split(/\s+/);

export async function workflowEventChartPng(chart: HTMLElement): Promise<Blob> {
  // Snapshot immediately so a subsequent edit or scroll cannot change the export.
  const copy = chart.cloneNode(true) as HTMLElement;
  copy.removeAttribute('id');
  copy.classList.add('event-chart-snapshot');
  copy
    .querySelectorAll('.event-chart-export, .recharts-tooltip-wrapper, .recharts-tooltip-cursor')
    .forEach((el) => el.remove());

  // Keep the same inherited styles and width without moving or scrolling the live modal.
  const host = document.createElement('div');
  host.inert = true;
  host.style.cssText = 'position:fixed;inset:0 auto auto 0;height:0;overflow:hidden;pointer-events:none';
  host.style.width = chart.offsetWidth + 'px';
  copy.style.margin = '0';
  host.append(copy);
  const { toBlob } = await import('html-to-image');
  if (!chart.isConnected) throw new Error('Chart closed');
  chart.after(host);
  try {
    const area = copy.offsetWidth * copy.offsetHeight;
    if (!area) throw new Error('Chart has no visible area');
    const blob = await toBlob(copy, {
      skipFonts: true,
      includeStyleProperties: chartStyles,
      // Keep small charts sharp and bound the output canvas to 16 megapixels.
      pixelRatio: Math.min(2, Math.sqrt(16_000_000 / area)),
    });
    if (!blob) throw new Error('Could not encode chart');
    return blob;
  } finally {
    host.remove();
  }
}
