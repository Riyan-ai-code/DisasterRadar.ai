import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';

export default function SplineAiGuardian({
  probability = 78.4,
  riskLevel = 'HIGH',
  rainfall24h = 85,
  elevation = 20,
  location = 'Mira Bhayandar'
}) {
  const mountRef = useRef(null);
  const interactionRef = useRef({
    mouseX: 0,
    mouseY: 0,
    isDragging: false,
    lastClientX: 0,
    lastClientY: 0,
    orbitYaw: 0,
    orbitPitch: 0,
    pulseBoost: 0
  });
  const [isHovered, setIsHovered] = useState(false);
  const [pulseCount, setPulseCount] = useState(0);

  // Map risk to primary illumination color
  const getRiskColorHex = (risk, prob) => {
    if (risk === 'CRITICAL' || risk === 'SEVERE' || prob >= 70) return 0xef4444; // Crimson
    if (risk === 'HIGH' || prob >= 50) return 0xf97316; // Amber-Orange
    if (risk === 'MODERATE' || prob >= 30) return 0xeab308; // Warning Amber
    return 0x06b6d4; // Cyan Guardian Blue
  };

  const currentRiskHex = getRiskColorHex(riskLevel, probability);
  const currentRiskCss = riskLevel === 'CRITICAL' || riskLevel === 'SEVERE' || probability >= 70
    ? '#ef4444' : (probability >= 50 ? '#f97316' : (probability >= 30 ? '#eab308' : '#06b6d4'));

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const width = container.clientWidth || 460;
    const height = container.clientHeight || 340;

    // 1. Scene & Camera Setup
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, width / height, 0.1, 100);
    camera.position.set(0, 1.2, 4.2);

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
      renderer.setSize(width, height);
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      renderer.shadowMap.enabled = true;
      container.appendChild(renderer.domElement);
    } catch (e) {
      console.warn('WebGL context creation failed for SplineAiGuardian:', e);
      return;
    }

    // 2. Lighting Rig
    const ambientLight = new THREE.AmbientLight(0x0f172a, 1.6);
    scene.add(ambientLight);

    const keyLight = new THREE.DirectionalLight(0x38bdf8, 2.5);
    keyLight.position.set(3, 5, 4);
    scene.add(keyLight);

    const rimLight = new THREE.PointLight(currentRiskHex, 3.2, 10);
    rimLight.position.set(-3, 3, -2);
    scene.add(rimLight);

    const guardianGroup = new THREE.Group();
    scene.add(guardianGroup);

    // 3. Materials
    const chassisMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      metalness: 0.88,
      roughness: 0.22,
    });

    const armorMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      metalness: 0.65,
      roughness: 0.35,
    });

    const glowMat = new THREE.MeshBasicMaterial({
      color: currentRiskHex,
      transparent: true,
      opacity: 0.9
    });

    const holoWireMat = new THREE.MeshBasicMaterial({
      color: currentRiskHex,
      wireframe: true,
      transparent: true,
      opacity: 0.55
    });

    // 4. Humanoid Rescue Guardian Geometry
    // Head / Helmet
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 1.62, 0);

    const helmetGeo = new THREE.SphereGeometry(0.24, 24, 24);
    helmetGeo.scale(1, 1.15, 1.05);
    const helmet = new THREE.Mesh(helmetGeo, chassisMat);
    headGroup.add(helmet);

    // Expressive Digital Visor Eyes
    const visorGeo = new THREE.CylinderGeometry(0.18, 0.18, 0.08, 18, 1, false, -Math.PI / 3, (2 * Math.PI) / 3);
    const visor = new THREE.Mesh(visorGeo, glowMat);
    visor.rotation.z = Math.PI / 2;
    visor.position.set(0, 0.02, 0.16);
    headGroup.add(visor);

    guardianGroup.add(headGroup);

    // Torso / Chest Armor
    const torsoGeo = new THREE.CylinderGeometry(0.32, 0.22, 0.72, 16);
    const torso = new THREE.Mesh(torsoGeo, armorMat);
    torso.position.set(0, 1.05, 0);
    guardianGroup.add(torso);

    // Chest Core Holographic Environmental Monitor
    const coreGeo = new THREE.TorusGeometry(0.11, 0.022, 16, 32);
    const coreMesh = new THREE.Mesh(coreGeo, glowMat);
    coreMesh.position.set(0, 1.15, 0.26);
    guardianGroup.add(coreMesh);

    const coreCenterGeo = new THREE.SphereGeometry(0.05, 16, 16);
    const coreCenter = new THREE.Mesh(coreCenterGeo, glowMat);
    coreCenter.position.set(0, 1.15, 0.26);
    guardianGroup.add(coreCenter);

    // Shoulders & Arms
    const shoulderLGeo = new THREE.SphereGeometry(0.12, 16, 16);
    const shoulderL = new THREE.Mesh(shoulderLGeo, chassisMat);
    shoulderL.position.set(-0.42, 1.28, 0);
    guardianGroup.add(shoulderL);

    const shoulderR = shoulderL.clone();
    shoulderR.position.set(0.42, 1.28, 0);
    guardianGroup.add(shoulderR);

    // Left Arm resting in operational stance
    const armLGeo = new THREE.CylinderGeometry(0.065, 0.055, 0.5, 12);
    const armL = new THREE.Mesh(armLGeo, armorMat);
    armL.position.set(-0.44, 0.92, 0.05);
    armL.rotation.z = 0.15;
    guardianGroup.add(armL);

    // Right Arm raised projecting holographic 3D terrain
    const armRGeo = new THREE.CylinderGeometry(0.065, 0.055, 0.48, 12);
    const armR = new THREE.Mesh(armRGeo, armorMat);
    armR.position.set(0.44, 1.05, 0.22);
    armR.rotation.x = -Math.PI / 3;
    armR.rotation.z = -0.35;
    guardianGroup.add(armR);

    // Hand projector palm node
    const handNodeGeo = new THREE.SphereGeometry(0.06, 16, 16);
    const handNode = new THREE.Mesh(handNodeGeo, glowMat);
    handNode.position.set(0.56, 1.18, 0.45);
    guardianGroup.add(handNode);

    // Lower Chassis & Base Stand
    const waistGeo = new THREE.CylinderGeometry(0.20, 0.25, 0.35, 16);
    const waist = new THREE.Mesh(waistGeo, chassisMat);
    waist.position.set(0, 0.58, 0);
    guardianGroup.add(waist);

    // 5. Projected 3D Floating Holographic Terrain / Contour Map
    const holoGroup = new THREE.Group();
    holoGroup.position.set(0.68, 1.28, 0.55);
    guardianGroup.add(holoGroup);

    // Floating 3D Contour Elevation Mesh
    const terrainGeo = new THREE.PlaneGeometry(0.75, 0.75, 14, 14);
    const pos = terrainGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const vx = pos.getX(i);
      const vy = pos.getY(i);
      const dist = Math.sqrt(vx * vx + vy * vy);
      const zWave = Math.sin(dist * 9.0) * 0.12 - (dist * 0.1);
      pos.setZ(i, zWave);
    }
    terrainGeo.computeVertexNormals();

    const terrainMesh = new THREE.Mesh(terrainGeo, holoWireMat);
    terrainMesh.rotation.x = -Math.PI / 2.3;
    holoGroup.add(terrainMesh);

    // Concentric Radar Scan Rings
    const radarRingGeo = new THREE.RingGeometry(0.42, 0.45, 32);
    const radarRing = new THREE.Mesh(radarRingGeo, glowMat);
    radarRing.rotation.x = -Math.PI / 2.3;
    holoGroup.add(radarRing);

    // Expanding Sonar Shockwave Ring (triggered on click)
    const shockwaveMat = new THREE.MeshBasicMaterial({
      color: currentRiskHex,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.0
    });
    const shockwaveGeo = new THREE.RingGeometry(0.18, 0.24, 36);
    const shockwaveRing = new THREE.Mesh(shockwaveGeo, shockwaveMat);
    shockwaveRing.rotation.x = -Math.PI / 2.3;
    holoGroup.add(shockwaveRing);

    // Base Holographic Platform Ring under Guardian
    const baseRingGeo = new THREE.RingGeometry(0.55, 0.62, 48);
    const baseRing = new THREE.Mesh(baseRingGeo, holoWireMat);
    baseRing.rotation.x = -Math.PI / 2;
    baseRing.position.set(0, 0.35, 0);
    guardianGroup.add(baseRing);

    // 6. Environmental Particles (Rain & Atmospheric Data Nodes)
    const particleCount = 180;
    const rainGeo = new THREE.BufferGeometry();
    const rainPositions = new Float32Array(particleCount * 3);

    for (let i = 0; i < particleCount * 3; i += 3) {
      rainPositions[i] = (Math.random() - 0.5) * 4.5;
      rainPositions[i + 1] = Math.random() * 3.5;
      rainPositions[i + 2] = (Math.random() - 0.5) * 3.0;
    }
    rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPositions, 3));

    const rainMat = new THREE.PointsMaterial({
      color: 0x38bdf8,
      size: 0.024,
      transparent: true,
      opacity: 0.65
    });
    const rainSystem = new THREE.Points(rainGeo, rainMat);
    scene.add(rainSystem);

    // 7. Real-Time Mouse Parallax, Drag-to-Orbit & Click Sonar Pulse
    const handleMouseMove = (e) => {
      const rect = container.getBoundingClientRect();
      const x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
      const y = -(((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 - 1);
      interactionRef.current.mouseX = Math.max(-1.4, Math.min(1.4, x));
      interactionRef.current.mouseY = Math.max(-1.4, Math.min(1.4, y));

      if (interactionRef.current.isDragging) {
        const dx = e.clientX - interactionRef.current.lastClientX;
        const dy = e.clientY - interactionRef.current.lastClientY;
        interactionRef.current.orbitYaw += dx * 0.012;
        interactionRef.current.orbitPitch = Math.max(
          -0.45,
          Math.min(0.45, interactionRef.current.orbitPitch + dy * 0.008)
        );
        interactionRef.current.lastClientX = e.clientX;
        interactionRef.current.lastClientY = e.clientY;
      }
    };

    const handlePointerDown = (e) => {
      interactionRef.current.isDragging = true;
      interactionRef.current.lastClientX = e.clientX;
      interactionRef.current.lastClientY = e.clientY;
      interactionRef.current.pulseBoost = 1.0;
      setPulseCount((c) => c + 1);
    };

    const handlePointerUp = () => {
      interactionRef.current.isDragging = false;
    };

    window.addEventListener('mousemove', handleMouseMove);
    container.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('pointerup', handlePointerUp);

    // 8. Animation Loop
    let animId;
    const startTime = performance.now();

    const animate = () => {
      animId = requestAnimationFrame(animate);
      const elapsed = (performance.now() - startTime) * 0.001;
      const state = interactionRef.current;

      // Subtle Breathing / Idle Levitation
      guardianGroup.position.y = Math.sin(elapsed * 1.8) * 0.04 - 0.15;

      // Live Mouse Parallax head tracking + Interactive Drag Orbit
      headGroup.rotation.y = THREE.MathUtils.lerp(headGroup.rotation.y, state.mouseX * 0.48, 0.08);
      headGroup.rotation.x = THREE.MathUtils.lerp(headGroup.rotation.x, -state.mouseY * 0.32, 0.08);
      guardianGroup.rotation.y = THREE.MathUtils.lerp(
        guardianGroup.rotation.y,
        state.orbitYaw + state.mouseX * 0.25,
        0.07
      );
      guardianGroup.rotation.x = THREE.MathUtils.lerp(
        guardianGroup.rotation.x,
        state.orbitPitch - state.mouseY * 0.08,
        0.07
      );

      // Rotate Holographic Map & Base Platform
      const spinMult = 1.0 + state.pulseBoost * 3.0;
      terrainMesh.rotation.z += 0.008 * spinMult;
      radarRing.rotation.z -= 0.012 * spinMult;
      baseRing.rotation.z += 0.006 * spinMult;

      // Animate Click Sonar Shockwave
      if (state.pulseBoost > 0.01) {
        const sScale = 1.0 + (1.0 - state.pulseBoost) * 3.2;
        shockwaveRing.scale.set(sScale, sScale, 1);
        shockwaveMat.opacity = state.pulseBoost * 0.85;
        state.pulseBoost *= 0.93;
      } else {
        shockwaveMat.opacity = 0.0;
      }

      const pulseScale = 1 + Math.sin(elapsed * 4.0) * 0.08 + state.pulseBoost * 0.25;
      coreMesh.scale.set(pulseScale, pulseScale, pulseScale);

      // Rain Particles Flow
      const posArray = rainGeo.attributes.position.array;
      for (let i = 1; i < particleCount * 3; i += 3) {
        posArray[i] -= 0.035;
        if (posArray[i] < 0) {
          posArray[i] = 3.5;
        }
      }
      rainGeo.attributes.position.needsUpdate = true;

      renderer.render(scene, camera);
    };

    animate();

    // Resize handler
    const handleResize = () => {
      if (!container) return;
      const w = container.clientWidth;
      const h = container.clientHeight;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', handleResize);

    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      container.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('resize', handleResize);
      cancelAnimationFrame(animId);
      if (renderer.domElement && container.contains(renderer.domElement)) {
        container.removeChild(renderer.domElement);
      }
      renderer.dispose();
    };
  }, [currentRiskHex]);

  return (
    <div
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        minHeight: '320px',
        cursor: 'grab'
      }}
    >
      <div ref={mountRef} style={{ width: '100%', height: '100%', position: 'absolute', top: 0, left: 0 }} />

      {/* Interactive 3D Control Pill */}
      <div
        style={{
          position: 'absolute',
          top: '10px',
          right: '12px',
          background: isHovered ? 'rgba(2, 132, 199, 0.28)' : 'rgba(10, 16, 28, 0.72)',
          border: `1px solid ${isHovered ? '#38bdf8' : 'rgba(56, 189, 248, 0.3)'}`,
          borderRadius: '999px',
          padding: '4px 10px',
          fontSize: '0.66rem',
          fontWeight: 700,
          color: '#38bdf8',
          backdropFilter: 'blur(8px)',
          boxShadow: isHovered ? '0 0 14px rgba(56, 189, 248, 0.35)' : 'none',
          transition: 'all 0.2s ease',
          pointerEvents: 'none',
          display: 'flex',
          alignItems: 'center',
          gap: '6px'
        }}
      >
        <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: '#38bdf8', boxShadow: '0 0 6px #38bdf8' }} />
        <span>3D Interactive • Drag to Orbit • Click to Scan {pulseCount > 0 ? `(${pulseCount})` : ''}</span>
      </div>

      {/* Floating Holographic Telemetry HUD over the Guardian */}
      <div
        style={{
          position: 'absolute',
          bottom: '12px',
          left: '12px',
          right: '12px',
          background: 'rgba(10, 16, 28, 0.82)',
          backdropFilter: 'blur(12px)',
          border: `1px solid ${currentRiskCss}44`,
          borderRadius: '10px',
          padding: '8px 12px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          boxShadow: `0 8px 24px rgba(0,0,0,0.5), 0 0 16px ${currentRiskCss}22`,
          pointerEvents: 'none'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <div
            style={{
              width: '10px',
              height: '10px',
              borderRadius: '50%',
              backgroundColor: currentRiskCss,
              boxShadow: `0 0 8px ${currentRiskCss}`
            }}
          />
          <div>
            <div style={{ fontSize: '0.65rem', textTransform: 'uppercase', color: '#94a3b8', letterSpacing: '0.05em' }}>
              Guardian Intelligence Active
            </div>
            <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#f8fafc' }}>
              {location} • {riskLevel} RISK
            </div>
          </div>
        </div>

        <div style={{ display: 'flex', gap: '14px', textAlign: 'right' }}>
          <div>
            <div style={{ fontSize: '0.62rem', color: '#94a3b8' }}>Rain 24h</div>
            <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#38bdf8' }}>{rainfall24h} mm</div>
          </div>
          <div>
            <div style={{ fontSize: '0.62rem', color: '#94a3b8' }}>Elevation</div>
            <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#e2e8f0' }}>{elevation} m</div>
          </div>
          <div>
            <div style={{ fontSize: '0.62rem', color: '#94a3b8' }}>AI Probability</div>
            <div style={{ fontSize: '0.88rem', fontWeight: 800, color: currentRiskCss }}>{probability}%</div>
          </div>
        </div>
      </div>
    </div>
  );
}
