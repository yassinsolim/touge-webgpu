import type { Color, MeshStandardMaterial, Vector3 } from 'three';
import { CAR_LAMPS, carLamps, shared } from '../render/uniforms';
import type { LampField } from '../world/lamps';

/** Lights a car material with the nearest street lamps, highlights and clear coat included. */
export function litByLamps<T extends MeshStandardMaterial>(material: T): T {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uLampAt = carLamps.uLampAt;
    shader.uniforms.uLampColor = carLamps.uLampColor;
    shader.uniforms.uLampGain = shared.uLampGain;
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\nuniform vec3 uLampAt[${CAR_LAMPS}];\nuniform vec3 uLampColor[${CAR_LAMPS}];\nuniform float uLampGain;`,
      )
      .replace(
        '#include <lights_fragment_maps>',
        `#include <lights_fragment_maps>
        for (int i = 0; i < ${CAR_LAMPS}; i++) {
          vec3 toLamp = (viewMatrix * vec4(uLampAt[i], 1.0)).xyz - geometryPosition;
          float d2 = dot(toLamp, toLamp);
          IncidentLight lamp;
          lamp.direction = toLamp / sqrt(d2);
          lamp.color = uLampColor[i] * uLampGain * 3.2 / (d2 + 6.0);
          lamp.visible = true;
          RE_Direct(lamp, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
        }`,
      );
  };
  material.customProgramCacheKey = () => 'car-lit';
  return material;
}

const REACH = 46;

/** Picks the lamps around a car and fades each in and out with distance, so none pops. */
export function aimLamps(field: LampField, at: Vector3, from: number, count: number): void {
  const nearest = field.nearest(at.x, at.z, count);
  for (let i = 0; i < count; i++) {
    const color: Color = carLamps.uLampColor.value[from + i]!;
    const lamp = nearest[i];
    if (!lamp) {
      color.setRGB(0, 0, 0);
      continue;
    }
    carLamps.uLampAt.value[from + i]!.set(lamp.x, lamp.y, lamp.z);
    const d = Math.hypot(lamp.x - at.x, lamp.z - at.z);
    const fade = Math.max(0, 1 - (d / REACH) ** 2);
    color.copy(lamp.color).multiplyScalar(lamp.power * fade * fade);
  }
}
