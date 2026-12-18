// 以平行投影绘制包的剖面。按远近顺序覆印每条等距截线，遮住山脊后的部分。
function assemblyPlate() {
  const point = (x, y, z) => [220 + 185 * x + 139 * y, 151 - 47 * x + 67 * y - z].map(n => n.toFixed(1)).join(',');
  const wave = (x, y) => {
    const ridge = (a,b,w,h) => Math.exp(-(((x-a)/w)**2 + ((y-b)/h)**2));
    return (100 * ridge(.57,.36,.22,.38) + 57 * ridge(.25,.67,.17,.20) + 31 * ridge(.84,.76,.15,.18)) *
      Math.sin(Math.PI*x)**.48 * Math.sin(Math.PI*y)**.54;
  };
  const corner = (x,y,z) => point(x-.5,y-.5,z);
  const plane = (z) => [corner(0,0,z),corner(1,0,z),corner(1,1,z),corner(0,1,z)].join(' ');
  const strips = Array.from({length: 64}, (_,i) => {
    const y = i / 63;
    const line = Array.from({length: 81}, (_,j) => corner(j/80, y, wave(j/80,y))).join(' ');
    return `<polyline points="${line}"/>`;
  });
  const hatch = Array.from({ length: 90 }, (_,i) => `M${corner(i/89,0,-26)} L${corner(i/89,1,-26)}`).join(' ');
  const corners = [[0,0],[1,0],[0,1],[1,1]];
  return `<svg class="plate" viewBox="0 0 440 290" fill="none" stroke="currentColor" stroke-linejoin="round" aria-hidden="true">
    <g stroke-width=".7" opacity=".6">
      <path stroke-dasharray="2 4" d="${corners.map(([x,y]) => `M${corner(x,y,30)} L${corner(x,y,-70)}`).join(' ')}"/>
      <path d="M21 69h10m-5-5v10m378 120h10m-5-5v10M74 215h10m-5-5v10M366 47h10m-5-5v10"/>
    </g>
    <g fill="var(--canvas)">
      ${[-52,-48,-44].map(z => `<polygon points="${plane(z)}"/>`).join('')}
      <g class="plate-leaf" stroke="#b36832"><polygon points="${plane(-26)}"/><path d="${hatch}" stroke-width=".8"/></g>
      <g class="plate-surface"><polygon points="${plane(0)}"/><g stroke-width=".95">${strips.join('')}</g></g>
    </g>
  </svg>`;
}
