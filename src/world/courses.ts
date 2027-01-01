import type { CourseDef, CourseId } from './track';

export const COURSES: Record<CourseId, CourseDef> = {
  hakone: {
    id: 'hakone',
    name: 'Mt. Hakone Midnight',
    kanji: '箱根',
    tagline: 'Hairpins, camber and a wet descent',
    kind: 'touge',
    halfWidth: 5.4,
    railGap: 0.9,
    smoothing: 11,
    bankGain: 2.4,
    maxBank: 0.1,
    tunnels: [
      [0.262, 0.302],
      [0.7, 0.752],
    ],
    sectors: 4,
    points: [
      [0, -100, 2], [0, 0, 0], [0, 110, 3], [35, 200, 8], [25, 290, 14], [-45, 350, 20],
      [-50, 440, 26], [30, 500, 32], [130, 500, 38], [230, 470, 45], [330, 490, 52],
      [395, 455, 56], [370, 395, 60], [280, 385, 66], [190, 380, 72],
      [130, 345, 77], [150, 285, 82], [240, 285, 88], [340, 300, 94],
      [430, 290, 99], [480, 240, 102], [440, 185, 103], [350, 195, 100], [250, 200, 95],
      [150, 190, 89], [105, 140, 84], [140, 90, 79], [230, 100, 72], [320, 90, 64],
      [390, 30, 55], [370, -60, 46], [270, -90, 38], [220, -160, 30], [260, -250, 23],
      [210, -330, 16], [110, -330, 11], [60, -260, 7], [20, -190, 4],
    ],
  },
  bayshore: {
    id: 'bayshore',
    name: 'Bayshore Midnight Loop',
    kanji: '湾岸',
    tagline: 'Three lanes, long sweepers, flat out',
    kind: 'highway',
    halfWidth: 7.6,
    railGap: 0.5,
    smoothing: 40,
    bankGain: 9,
    maxBank: 0.07,
    tunnels: [
      [0.2, 0.275],
      [0.61, 0.7],
    ],
    sectors: 4,
    points: [
      [0, -400, 16], [0, 0, 15], [0, 500, 16], [60, 900, 22], [300, 1150, 27], [700, 1200, 20],
      [1050, 1050, 15], [1200, 700, 18], [1100, 350, 26], [1150, 0, 24], [1250, -350, 17],
      [1050, -700, 14], [650, -800, 18], [350, -700, 24], [120, -630, 21],
    ],
  },
};

export const COURSE_IDS: readonly CourseId[] = ['hakone', 'bayshore'];
