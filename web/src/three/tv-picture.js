import * as THREE from 'three';

// A small texture is enough for a TV in the floor plan. Match the screen aspect
// so scaling an image to the canvas height preserves its proportions in 3D.
export function createTVPicture(screen, load, redraw) {
  let source = null, pending, mesh, canvas;

  function set(next) {
    if (next === source) return;
    source = next;
    pending?.abort();
    if (mesh?.visible) { mesh.visible = false; redraw(); }
    if (!next) return;
    const request = new AbortController();
    pending = request;
    void update(next, request.signal);
  }

  async function update(url, signal) {
    try {
      const blob = await load(url, signal);
      if (signal.aborted) return;
      const objectURL = URL.createObjectURL(blob);
      const image = new Image();
      try {
        image.src = objectURL;
        await image.decode();
        if (signal.aborted) return;
        if (!mesh) {
          screen.geometry.computeBoundingBox();
          const bounds = screen.geometry.boundingBox;
          const width = bounds.max.x - bounds.min.x;
          const height = bounds.max.y - bounds.min.y;
          canvas = document.createElement('canvas');
          canvas.width = 512;
          canvas.height = Math.round(canvas.width * height / width);
          const map = new THREE.CanvasTexture(canvas);
          map.colorSpace = THREE.SRGBColorSpace;
          const material = new THREE.MeshBasicMaterial({ map, toneMapped: false });
          material.userData.live = true;
          mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material);
          // The screen geometry starts at y=0; a plane is centred on its origin.
          bounds.getCenter(mesh.position);
          mesh.position.z = bounds.max.z + 0.0002;
          mesh.position.add(screen.position);
          // Static batching hides the original screen mesh and draws a replacement.
          // Keep the picture under the moving TV model, not under that hidden mesh.
          screen.parent.add(mesh);
        }
        const ctx = canvas.getContext('2d');
        const w = canvas.height * image.naturalWidth / image.naturalHeight;
        ctx.fillStyle = '#000';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(image, (canvas.width - w) / 2, 0, w, canvas.height);
        mesh.material.map.needsUpdate = true;
        mesh.visible = true;
        redraw();
      } finally {
        URL.revokeObjectURL(objectURL);
      }
    } catch { /* Keep the original screen if the image is unavailable or blocked. */ }
  }

  return {
    set,
    dispose() {
      pending?.abort();
      if (!mesh) return;
      mesh.removeFromParent();
      mesh.geometry.dispose();
      mesh.material.map.dispose();
      mesh.material.dispose();
    },
  };
}
