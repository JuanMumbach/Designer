import * as THREE from 'three';

const noopRaycast = () => {};

export function createEdgeOutlines(group: THREE.Object3D): THREE.LineSegments[] {
  const lines: THREE.LineSegments[] = [];
  group.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      const edgeGeometry = new THREE.EdgesGeometry(child.geometry, 30);
      const line = new THREE.LineSegments(edgeGeometry, new THREE.LineBasicMaterial({ color: 'black' }));
      line.raycast = noopRaycast;
      line.position.copy(child.position);
      line.rotation.copy(child.rotation);
      line.scale.copy(child.scale);
      line.visible = false;
      child.parent?.add(line);
      lines.push(line);
    }
  });
  return lines;
}

export function disposeEdgeOutlines(lines: THREE.LineSegments[]): void {
  for (const line of lines) {
    line.parent?.remove(line);
    line.geometry.dispose();
    (line.material as THREE.Material).dispose();
  }
}

export function updateEdgeOutlines(
  lines: THREE.LineSegments[],
  hideObject: boolean,
  isSelected: boolean
): void {
  for (const line of lines) {
    line.visible = hideObject || isSelected;
    const material = line.material as THREE.LineBasicMaterial;
    material.depthTest = !isSelected;
    line.renderOrder = isSelected ? 990 : 0;
  }
}
