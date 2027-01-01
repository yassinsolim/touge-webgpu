import { Color, Matrix4, Vector3, type IUniform, type Texture } from 'three';

/**
 * Values every custom shader reads. They are shared by reference, so one write per
 * frame reaches all materials.
 */
export const shared = {
  uTime: { value: 0 } as IUniform<number>,
  /** Strength of street lamps and signs. Low in daylight. */
  uLampGain: { value: 1 } as IUniform<number>,
  /** 0 dry, 1 standing water. */
  uWet: { value: 1 } as IUniform<number>,
  uRain: { value: 1 } as IUniform<number>,
  uFogColor: { value: new Color(0x05070c) } as IUniform<Color>,
  uFogDensity: { value: 0.004 } as IUniform<number>,
  uReflection: { value: null } as IUniform<Texture | null>,
  uReflectionMatrix: { value: new Matrix4() } as IUniform<Matrix4>,
  uReflectionOn: { value: 0 } as IUniform<number>,
  /** Player headlights: they light rain and retroreflectors. */
  uBeamPosition: { value: new Vector3() } as IUniform<Vector3>,
  uBeamDirection: { value: new Vector3(0, 0, 1) } as IUniform<Vector3>,
  uBeamOn: { value: 1 } as IUniform<number>,
};

/** Objects that must not appear in the wet-road mirror: the road itself and the ground. */
export const LAYER_GROUND = 1;

export const FOG_GLSL = /* glsl */ `
uniform vec3 uFogColor;
uniform float uFogDensity;
vec3 applyFog(vec3 color, float depth) {
  float f = exp(-uFogDensity * uFogDensity * depth * depth);
  return mix(uFogColor, color, f);
}
float fogLeft(float depth) { return exp(-uFogDensity * uFogDensity * depth * depth); }
`;

export const HASH_GLSL = /* glsl */ `
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
`;

export const fogUniforms = (): Record<string, IUniform> => ({
  uFogColor: shared.uFogColor,
  uFogDensity: shared.uFogDensity,
});

/** Street lamps nearest to the cars. Car paint is lit by these one by one, so highlights sweep over it. */
export const CAR_LAMPS = 4;
export const carLamps = {
  uLampAt: { value: Array.from({ length: CAR_LAMPS }, () => new Vector3()) } as IUniform<Vector3[]>,
  uLampColor: { value: Array.from({ length: CAR_LAMPS }, () => new Color(0)) } as IUniform<Color[]>,
};
