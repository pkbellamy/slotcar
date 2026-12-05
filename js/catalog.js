/* Default Tyco HO track inventory. Radii are nominal centerline radii in inches;
 * all values (and quantities) are editable in the app. */
(function (root) {
  'use strict';
  const DEFAULT_PIECES = [
    { id: 'term9', name: 'Terminal straight 9"', kind: 'straight', length: 9, terminal: true, owned: 1 },
    { id: 's15', name: 'Straight 15"', kind: 'straight', length: 15, owned: 2 },
    { id: 's9', name: 'Straight 9"', kind: 'straight', length: 9, owned: 6 },
    { id: 's6', name: 'Straight 6"', kind: 'straight', length: 6, owned: 2 },
    { id: 's3', name: 'Straight 3"', kind: 'straight', length: 3, owned: 2 },
    { id: 'x90', name: 'Crossover 90°', kind: 'crossover', length: 9, crossAngle: 90, owned: 1 },
    { id: 'x45', name: 'Crossover 45°', kind: 'crossover', length: 9, crossAngle: 45, owned: 1 },
    { id: 'c6q', name: '6" radius 1/4 curve', kind: 'curve', radius: 6, angle: 90, owned: 4 },
    { id: 'c9q', name: '9" radius 1/4 curve', kind: 'curve', radius: 9, angle: 90, owned: 8 },
    { id: 'c9e', name: '9" radius 1/8 curve', kind: 'curve', radius: 9, angle: 45, owned: 4 },
    { id: 'c12e', name: '12" radius 1/8 curve', kind: 'curve', radius: 12, angle: 45, owned: 4 },
    { id: 'c15e', name: '15" radius 1/8 curve', kind: 'curve', radius: 15, angle: 45, owned: 4 },
  ];

  const COLORS = ['#e4572e', '#29a3e0', '#76b041', '#ffc914', '#9b5de5', '#f15bb5', '#00bbb4', '#ff8c42', '#8d99ae', '#c0e8f9', '#d4a373', '#a7c957'];

  function describe(def) {
    if (def.kind === 'crossover') return `Crossover ${def.crossAngle}° · ${def.length}" each way`;
    if (def.kind === 'straight') return `Straight ${def.length}"` + (def.terminal ? ' (terminal)' : '');
    return `Curve R${def.radius}" × ${def.angle}°`;
  }

  root.SlotCatalog = { DEFAULT_PIECES, COLORS, describe };
})(typeof window !== 'undefined' ? window : globalThis);
