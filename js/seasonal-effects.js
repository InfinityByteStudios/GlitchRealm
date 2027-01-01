// GlitchRealm — Seasonal Effects
// Reads site_config/seasonal_effects from Firestore and renders seasonal effects.
// Fireworks play regardless of prefers-reduced-motion; other seasonal motion respects it.

(function () {
    'use strict';

    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const path = window.location.pathname;
    if (path.startsWith('/admin') || path === '/maintenance.html') return;
    const isHomepage = path === '/' || path === '/index.html';
    const isFireworksPreview = isHomepage &&
        new URLSearchParams(window.location.search).get('fireworks') === 'preview';

    const INTENSITY_MAP = { low: 15, medium: 30, high: 50 };
    let activeEffects = [];
    let container = null;
    let toggleBtn = null;
    let effectsVisible = true;
    let fireworksFrame = 0;
    let fireworksResizeHandler = null;
    let fireworksVisibilityHandler = null;
    let greetingEl = null;
    let greetingTimer = 0;
    let greetingBlurEl = null;

    async function init() {
        if (isFireworksPreview) {
            activeEffects = [{ type: 'fireworks', intensity: 'high', color: '#00fff9', emoji: '🎆' }];
            injectStyles();
            createToggle();
            runEffects();
            return;
        }

        if (window.firebaseReady) await window.firebaseReady;
        const db = window.firebaseFirestore;
        if (!db) return;

        try {
            const docFn = window.firestoreDoc || (await import(
                'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js'
            )).doc;
            const getDocFn = window.firestoreGetDoc || (await import(
                'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js'
            )).getDoc;
            const snap = await getDocFn(docFn(db, 'site_config', 'seasonal_effects'));
            if (!snap.exists()) return;

            const data = snap.data();
            const now = Date.now();

            if (data.presets) {
                for (const [presetId, cfg] of Object.entries(data.presets)) {
                    if (!cfg.enabled) continue;
                    const isFireworks = isFireworksEffect(cfg) || presetId === 'fireworks';
                    if (isFireworks && !isHomepage) continue;
                    const s = toMs(cfg.startAt);
                    const e = toMs(cfg.endAt);
                    if (s && e && now >= s && now <= e) {
                        activeEffects.push(isFireworks ? { ...cfg, type: 'fireworks' } : cfg);
                    }
                }
            }
            if (data.custom && Array.isArray(data.custom)) {
                for (const cfg of data.custom) {
                    if (!cfg.enabled) continue;
                    const isFireworks = isFireworksEffect(cfg);
                    if (isFireworks && !isHomepage) continue;
                    const s = toMs(cfg.startAt);
                    const e = toMs(cfg.endAt);
                    if (s && e && now >= s && now <= e) {
                        activeEffects.push(isFireworks ? { ...cfg, type: 'fireworks' } : cfg);
                    }
                }
            }

            if (prefersReducedMotion) {
                activeEffects = activeEffects.filter(effect => effect.type === 'fireworks');
            }
            if (activeEffects.length === 0) return;

            injectStyles();
            createToggle();
            runEffects();
        } catch (e) {
            // Non-critical — fail silently
        }
    }

    function toMs(val) {
        if (!val) return null;
        if (val.toDate) return val.toDate().getTime();
        if (val.seconds) return val.seconds * 1000;
        const n = new Date(val).getTime();
        return isNaN(n) ? null : n;
    }

    function injectStyles() {
        if (document.getElementById('gr-fx-style')) return;
        const style = document.createElement('style');
        style.id = 'gr-fx-style';
        style.textContent = `
            @keyframes grFxFall {
                0%   { transform: translateY(-5vh) rotate(0deg);   opacity: 1; }
                85%  { opacity: 1; }
                100% { transform: translateY(105vh) rotate(360deg); opacity: 0; }
            }
            .gr-fx-particle {
                position: fixed;
                top: -5vh;
                pointer-events: none;
                z-index: 99998;
                user-select: none;
                will-change: transform, opacity;
                animation-name: grFxFall;
                animation-timing-function: linear;
                animation-fill-mode: forwards;
                animation-iteration-count: 1;
            }
            .gr-fx-backdrop-blur {
                position: fixed;
                inset: 0;
                z-index: 0;
                pointer-events: none;
                background: rgba(3,8,18,0.025);
                -webkit-backdrop-filter: blur(1.5px);
                backdrop-filter: blur(1.5px);
            }
            .gr-fx-sr-only {
                position: absolute;
                width: 1px;
                height: 1px;
                padding: 0;
                margin: -1px;
                overflow: hidden;
                clip: rect(0, 0, 0, 0);
                white-space: nowrap;
                border: 0;
            }
            .gr-fx-toggle {
                position: fixed;
                right: 16px;
                bottom: 80px;
                z-index: 99999;
                padding: 6px 12px;
                border-radius: 20px;
                border: 1px solid rgba(0,255,249,0.35);
                background: rgba(10,10,10,0.88);
                color: #00fff9;
                font-family: 'Rajdhani', sans-serif;
                font-size: 0.8rem;
                font-weight: 700;
                letter-spacing: 0.5px;
                cursor: pointer;
                display: flex;
                align-items: center;
                gap: 5px;
                backdrop-filter: blur(8px);
                transition: border-color 0.2s, color 0.2s, opacity 0.2s;
                opacity: 0.85;
                white-space: nowrap;
            }
            .gr-fx-toggle:hover { opacity: 1; border-color: #00fff9; }
            .gr-fx-toggle.off {
                border-color: rgba(255,71,87,0.35);
                color: rgba(255,255,255,0.4);
                opacity: 0.7;
            }
            .gr-fx-toggle.off:hover {
                border-color: #ff4757;
                color: #fff;
                opacity: 1;
            }
        `;
        document.head.appendChild(style);
    }

    function createToggle() {
        toggleBtn = document.createElement('button');
        toggleBtn.className = 'gr-fx-toggle';
        toggleBtn.setAttribute('aria-label', 'Hide seasonal effects');
        setToggleLabel(true);
        document.body.appendChild(toggleBtn);

        toggleBtn.addEventListener('click', () => {
            if (effectsVisible) {
                hideEffects();
            } else {
                runEffects();
            }
        });
    }

    function setToggleLabel(visible) {
        const emoji = getEffectEmojis(activeEffects[0])[0] || '✨';
        if (visible) {
            toggleBtn.innerHTML = `${emoji} <span>Hide effects</span>`;
            toggleBtn.setAttribute('aria-label', 'Hide seasonal effects');
        } else {
            toggleBtn.innerHTML = `${emoji} <span>Replay effects</span>`;
            toggleBtn.setAttribute('aria-label', 'Replay seasonal effects');
        }
    }

    function getEffectEmojis(cfg) {
        if (!cfg) return ['✨'];
        if (Array.isArray(cfg.emojis)) {
            const clean = cfg.emojis.map(v => String(v || '').trim()).filter(Boolean);
            if (clean.length) return clean;
        }
        if (cfg.emoji) return [cfg.emoji];
        return ['✨'];
    }

    function isFireworksEffect(cfg) {
        const emojis = getEffectEmojis(cfg);
        if (cfg.emoji) emojis.push(String(cfg.emoji).trim());
        return cfg.type === 'fireworks' ||
            emojis.some(emoji => emoji === '🎆' || emoji === '🎇');
    }

    function runEffects() {
        stopFireworks();
        clearGreeting();
        // Clear any existing container
        if (container && container.parentNode) container.parentNode.removeChild(container);

        container = document.createElement('div');
        container.className = 'gr-fx-container';
        container.setAttribute('aria-hidden', 'true');
        container.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:100%;pointer-events:none;z-index:99998;overflow:hidden;';
        document.body.appendChild(container);

        effectsVisible = true;
        if (toggleBtn) { toggleBtn.classList.remove('off'); setToggleLabel(true); }

        const fireworks = activeEffects.filter(fx => fx.type === 'fireworks');
        if (fireworks.length) spawnFireworks(fireworks);

        for (const fx of activeEffects) {
            if (fx.type !== 'fireworks') spawnParticles(fx);
        }
    }

    function clearGreeting() {
        if (greetingTimer) window.clearTimeout(greetingTimer);
        greetingTimer = 0;
        if (greetingEl) greetingEl.remove();
        greetingEl = null;
        if (greetingBlurEl) greetingBlurEl.remove();
        greetingBlurEl = null;
    }

    function showNewYearGreeting(canvas, onFinished) {
        greetingEl = document.createElement('span');
        greetingEl.className = 'gr-fx-sr-only';
        greetingEl.setAttribute('role', 'status');
        greetingEl.setAttribute('aria-live', 'polite');
        greetingEl.textContent = 'Happy New Year 2027';
        document.body.appendChild(greetingEl);

        greetingTimer = window.setTimeout(() => {
            greetingTimer = 0;
            clearGreeting();
            canvas.remove();
            stopFireworks();

            if (!activeEffects.some(effect => effect.type !== 'fireworks')) {
                effectsVisible = false;
                if (toggleBtn) {
                    toggleBtn.classList.add('off');
                    setToggleLabel(false);
                }
            }
            onFinished();
        }, 9000);
    }

    function stopFireworks() {
        if (fireworksFrame) cancelAnimationFrame(fireworksFrame);
        fireworksFrame = 0;
        if (fireworksResizeHandler) {
            window.removeEventListener('resize', fireworksResizeHandler);
            fireworksResizeHandler = null;
        }
        if (fireworksVisibilityHandler) {
            document.removeEventListener('visibilitychange', fireworksVisibilityHandler);
            fireworksVisibilityHandler = null;
        }
    }

    function spawnFireworks(configs) {
        const canvas = document.createElement('canvas');
        canvas.className = 'gr-fx-fireworks';
        canvas.setAttribute('aria-hidden', 'true');
        canvas.style.cssText = 'position:absolute;inset:0;z-index:1;width:100%;height:100%;pointer-events:none;';
        container.appendChild(canvas);

        const ctx = canvas.getContext('2d', { alpha: true, desynchronized: true });
        if (!ctx) return;

        const palette = ['#ffffff', '#00fff9', '#ff0080', '#ffd166', '#8a2be2'];
        configs.forEach(cfg => {
            if (/^#[0-9a-f]{6}$/i.test(cfg.color || '') && !palette.includes(cfg.color)) {
                palette.push(cfg.color);
            }
        });
        const intensity = ['high', 'medium', 'low'].find(level =>
            configs.some(cfg => cfg.intensity === level)) || 'medium';
        const isMobile = window.matchMedia('(pointer: coarse)').matches ||
            Math.min(window.innerWidth, window.innerHeight) < 520;
        const settings = {
            low: { burstSize: isMobile ? 42 : 56, launchDelay: 2150 },
            medium: { burstSize: isMobile ? 60 : 82, launchDelay: 1700 },
            high: { burstSize: isMobile ? 78 : 108, launchDelay: 1350 }
        }[intensity];
        const maxSparks = isMobile ? 300 : 520;
        const frameInterval = 1000 / 45;
        const alphaLevels = [0.88, 0.62, 0.34];
        const rockets = [];
        const sparks = [];
        const textStars = [];
        const flashes = [];
        let greetingStencil = null;
        let greetingStencilX = 0;
        let greetingStencilY = 0;
        let greetingStartedAt = 0;
        const drawBuckets = palette.map(() => alphaLevels.map(() => ({
            trails: [],
            heads: [],
            cores: []
        })));
        let nextLaunch = 0;
        let lastFrame = 0;
        let lastRender = 0;
        let startedAt = 0;
        let greetingShown = false;

        function resizeCanvas() {
            const maxCanvasPixels = isMobile ? 1600000 : 5500000;
            const areaRatio = Math.sqrt(maxCanvasPixels / (window.innerWidth * window.innerHeight));
            const ratio = Math.max(0.75, Math.min(window.devicePixelRatio || 1, isMobile ? 1 : 1.5, areaRatio));
            canvas.width = Math.round(window.innerWidth * ratio);
            canvas.height = Math.round(window.innerHeight * ratio);
            ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        }

        function hexToRgba(hex, alpha) {
            const value = hex.slice(1);
            const red = parseInt(value.slice(0, 2), 16);
            const green = parseInt(value.slice(2, 4), 16);
            const blue = parseInt(value.slice(4, 6), 16);
            return `rgba(${red},${green},${blue},${alpha})`;
        }

        function formGreeting(now, width, height) {
            const lines = ['HAPPY NEW YEAR', '2027'];
            const mask = document.createElement('canvas');
            const maskCtx = mask.getContext('2d', { willReadFrequently: true });
            if (!maskCtx) return;

            const maxTextWidth = Math.min(width * 0.92, 1160);
            let fontSize = Math.min(isMobile ? 64 : 110, width * 0.12, height * 0.12);
            maskCtx.font = `800 ${fontSize}px Rajdhani, sans-serif`;
            let textWidth = Math.max(...lines.map(line => maskCtx.measureText(line).width));
            if (textWidth > maxTextWidth) {
                fontSize *= maxTextWidth / textWidth;
                maskCtx.font = `800 ${fontSize}px Rajdhani, sans-serif`;
                textWidth = Math.max(...lines.map(line => maskCtx.measureText(line).width));
            }

            mask.width = Math.ceil(textWidth + fontSize * 0.2);
            mask.height = Math.ceil(fontSize * 2.45);
            maskCtx.font = `800 ${fontSize}px Rajdhani, sans-serif`;
            maskCtx.textAlign = 'center';
            maskCtx.textBaseline = 'middle';
            maskCtx.strokeStyle = '#fff';
            maskCtx.lineWidth = Math.max(2.5, fontSize * 0.055);
            maskCtx.lineJoin = 'round';
            const lineHeight = fontSize * 1.12;
            lines.forEach((line, index) => {
                const lineY = mask.height / 2 + (index - (lines.length - 1) / 2) * lineHeight;
                maskCtx.strokeText(line, mask.width / 2, lineY);
            });

            greetingStencil = mask;
            greetingStencilX = (width - mask.width) / 2;
            greetingStencilY = (height - mask.height) / 2;
            greetingStartedAt = now;
            const pixels = maskCtx.getImageData(0, 0, mask.width, mask.height).data;
            const sampleStep = 2;
            const targets = [];
            const offsetX = (width - mask.width) / 2;
            const offsetY = (height - mask.height) / 2;
            for (let y = 0; y < mask.height; y += sampleStep) {
                for (let x = 0; x < mask.width; x += sampleStep) {
                    if (pixels[(y * mask.width + x) * 4 + 3] > 160) {
                        targets.push({ x: offsetX + x, y: offsetY + y });
                    }
                }
            }
            if (!targets.length) return;

            const maxTextStars = maxSparks;
            const stride = Math.max(1, Math.ceil(targets.length / maxTextStars));
            greetingBlurEl = document.createElement('div');
            greetingBlurEl.className = 'gr-fx-backdrop-blur';
            container.insertBefore(greetingBlurEl, canvas);
            const sourceParticles = sparks.splice(0);
            const originX = width / 2;
            const originY = height / 2;
            textStars.length = 0;

            for (let index = 0; index < targets.length && textStars.length < maxTextStars; index += stride) {
                const target = targets[index];
                const source = sourceParticles[index % Math.max(sourceParticles.length, 1)];
                const angle = Math.random() * Math.PI * 2;
                const radius = 30 + Math.random() * Math.min(width, height) * 0.25;
                const startX = source
                    ? source.x + (Math.random() - 0.5) * 8
                    : originX + Math.cos(angle) * radius;
                const startY = source
                    ? source.y + (Math.random() - 0.5) * 8
                    : originY + Math.sin(angle) * radius;
                const dx = target.x - startX;
                const dy = target.y - startY;
                const distance = Math.max(1, Math.hypot(dx, dy));
                const colorRoll = Math.random();
                const colorIndex = colorRoll < 0.48 ? 0
                    : colorRoll < 0.73 ? 1
                        : colorRoll < 0.94 ? 3
                            : colorRoll < 0.99 ? 2
                                : Math.floor(Math.random() * palette.length);

                textStars.push({
                    startX,
                    startY,
                    x: startX,
                    y: startY,
                    previousX: startX,
                    previousY: startY,
                    targetX: target.x,
                    targetY: target.y,
                    perpendicularX: -dy / distance,
                    perpendicularY: dx / distance,
                    bend: (Math.random() - 0.5) * (isMobile ? 24 : 46),
                    started: now,
                    delay: Math.random() * 200,
                    duration: 600 + Math.random() * 400,
                    colorIndex,
                    size: 2.2 + Math.random() * 1.5,
                    hasHotCore: Math.random() < 0.85,
                    twinklePhase: Math.random() * Math.PI * 2
                });
            }

            flashes.push({
                x: originX,
                y: originY,
                color: '#ffffff',
                started: now,
                duration: 520,
                maxRadius: Math.min(width, height) * 0.22
            });
            showNewYearGreeting(canvas, () => { textStars.length = 0; });
        }

        function drawGreetingStencil(now) {
            if (!greetingStencil) return;
            ctx.globalCompositeOperation = 'lighter';
            ctx.globalAlpha = Math.min((now - greetingStartedAt) / 1000, 1) * 0.55;
            ctx.shadowColor = '#00fff9';
            ctx.shadowBlur = 12;
            ctx.drawImage(greetingStencil, greetingStencilX, greetingStencilY);
            ctx.shadowBlur = 0;
            ctx.globalAlpha = Math.min((now - greetingStartedAt) / 1000, 1) * 0.8;
            ctx.drawImage(greetingStencil, greetingStencilX, greetingStencilY);
            ctx.globalAlpha = 1;
        }

        function addSpark(x, y, angle, speed, colorIndex, duration, gravity, drag, size, crackleAt = 0) {
            if (sparks.length >= maxSparks) return;
            sparks.push({
                x,
                y,
                previousX: x,
                previousY: y,
                vx: Math.cos(angle) * speed,
                vy: Math.sin(angle) * speed,
                colorIndex,
                duration,
                life: 1,
                gravity,
                drag,
                size,
                crackleAt,
                hasHotCore: Math.random() < 0.32,
                twinkles: Math.random() < 0.4,
                twinklePhase: Math.random() * Math.PI * 2
            });
        }

        function launchRocket(now) {
            const startX = window.innerWidth * (0.12 + Math.random() * 0.76);
            const targetX = startX + (Math.random() - 0.5) * window.innerWidth * 0.18;
            rockets.push({
                startX,
                startY: window.innerHeight + 8,
                targetX,
                targetY: window.innerHeight * (0.15 + Math.random() * 0.37),
                colorIndex: 1 + Math.floor(Math.random() * (palette.length - 1)),
                started: now,
                duration: 900 + Math.random() * 520,
                drift: (Math.random() - 0.5) * (isMobile ? 16 : 30),
                trail: new Float32Array(24),
                trailCount: 0,
                trailIndex: 0,
                lastTrailSpark: now
            });
        }

        function explode(rocket, now) {
            const styleRoll = Math.random();
            const style = styleRoll < 0.42
                ? 'peony'
                : styleRoll < 0.79
                    ? 'chrysanthemum'
                    : styleRoll < 0.92
                        ? 'willow'
                        : 'ring';
            const count = Math.min(settings.burstSize, maxSparks - sparks.length);
            const mainColorIndex = rocket.colorIndex;

            for (let i = 0; i < count; i++) {
                const spread = style === 'ring' ? 0.035 : 0.18;
                const angle = (i / count) * Math.PI * 2 + (Math.random() - 0.5) * spread;
                const speed = style === 'willow'
                    ? 1.5 + Math.random() * 2.7
                    : style === 'ring'
                        ? 3 + Math.random() * 1.1
                        : 1.8 + Math.random() * 3.2;
                const colorRoll = Math.random();
                const colorIndex = colorRoll < 0.16
                    ? 0
                    : colorRoll < 0.9
                        ? mainColorIndex
                        : Math.floor(Math.random() * palette.length);
                const duration = style === 'willow'
                    ? 1900 + Math.random() * 750
                    : 1250 + Math.random() * 550;
                const gravity = style === 'willow' ? 0.045 : 0.034;
                const drag = style === 'willow' ? 0.991 : 0.984;
                addSpark(
                    rocket.targetX,
                    rocket.targetY,
                    angle,
                    speed,
                    colorIndex,
                    duration,
                    gravity,
                    drag,
                    0.8 + Math.random() * 1.1,
                    style !== 'willow' && Math.random() < 0.08 ? 0.35 + Math.random() * 0.2 : 0
                );
            }

            flashes.push({
                x: rocket.targetX,
                y: rocket.targetY,
                color: palette[mainColorIndex],
                started: now,
                duration: 360,
                maxRadius: 70 + Math.random() * 30
            });
        }

        function draw(now) {
            if (!canvas.isConnected || !effectsVisible) return;
            if (lastRender && now - lastRender < frameInterval) {
                fireworksFrame = requestAnimationFrame(draw);
                return;
            }
            const width = window.innerWidth;
            const height = window.innerHeight;
            const elapsed = lastFrame ? Math.min(now - lastFrame, 50) : 16.67;
            const step = elapsed / 16.67;
            lastRender = now;
            lastFrame = now;
            if (!startedAt) startedAt = now;
            ctx.globalAlpha = 1;
            ctx.globalCompositeOperation = 'destination-out';
            ctx.fillStyle = 'rgba(0,0,0,0.1)';
            ctx.fillRect(0, 0, width, height);
            ctx.globalCompositeOperation = 'lighter';

            if (now - startedAt < 3500 && now >= nextLaunch && rockets.length < 2) {
                launchRocket(now);
                nextLaunch = now + settings.launchDelay;
            }
            if (!greetingShown && now - startedAt >= 5000) {
                greetingShown = true;
                formGreeting(now, width, height);
            }

            for (let i = rockets.length - 1; i >= 0; i--) {
                const rocket = rockets[i];
                const progress = Math.min((now - rocket.started) / rocket.duration, 1);
                const easedProgress = 1 - Math.pow(1 - progress, 1.45);
                const x = rocket.startX + (rocket.targetX - rocket.startX) * easedProgress +
                    Math.sin(progress * Math.PI) * rocket.drift;
                const y = rocket.startY + (rocket.targetY - rocket.startY) * easedProgress;
                rocket.trail[rocket.trailIndex * 2] = x;
                rocket.trail[rocket.trailIndex * 2 + 1] = y;
                rocket.trailIndex = (rocket.trailIndex + 1) % 12;
                rocket.trailCount = Math.min(rocket.trailCount + 1, 12);

                if (now - rocket.lastTrailSpark >= 52) {
                    for (let ember = 0; ember < 2; ember++) {
                        addSpark(
                            x,
                            y,
                            Math.PI / 2 + (Math.random() - 0.5) * 2.2,
                            0.6 + Math.random() * 1.2,
                            rocket.colorIndex,
                            320 + Math.random() * 260,
                            0.055,
                            0.97,
                            0.65 + Math.random() * 0.5
                        );
                    }
                    rocket.lastTrailSpark = now;
                }

                const oldestTrailPoint = (rocket.trailIndex - rocket.trailCount + 12) % 12;
                const rocketColor = palette[rocket.colorIndex];
                ctx.lineCap = 'round';
                ctx.shadowColor = rocketColor;
                for (let point = 1; point < rocket.trailCount; point++) {
                    const from = ((oldestTrailPoint + point - 1) % 12) * 2;
                    const to = ((oldestTrailPoint + point) % 12) * 2;
                    const trailProgress = point / (rocket.trailCount - 1);
                    ctx.beginPath();
                    ctx.moveTo(rocket.trail[from], rocket.trail[from + 1]);
                    ctx.lineTo(rocket.trail[to], rocket.trail[to + 1]);
                    ctx.strokeStyle = '#fff0c2';
                    ctx.globalAlpha = 0.08 + trailProgress * 0.72;
                    ctx.lineWidth = 0.7 + trailProgress * 1.3;
                    ctx.shadowBlur = trailProgress > 0.75 ? 9 : 0;
                    ctx.stroke();
                }
                ctx.globalAlpha = 1;
                ctx.beginPath();
                ctx.arc(x, y, 2.3, 0, Math.PI * 2);
                ctx.fillStyle = '#ffffff';
                ctx.shadowBlur = 13;
                ctx.shadowColor = rocketColor;
                ctx.fill();
                ctx.shadowBlur = 0;

                if (progress === 1) {
                    explode(rocket, now);
                    rockets.splice(i, 1);
                }
            }

            for (let i = flashes.length - 1; i >= 0; i--) {
                const flash = flashes[i];
                const progress = (now - flash.started) / flash.duration;
                if (progress >= 1) {
                    flashes.splice(i, 1);
                    continue;
                }
                const radius = flash.maxRadius * (0.35 + progress * 0.65);
                const alpha = (1 - progress) * 0.62;
                const glow = ctx.createRadialGradient(flash.x, flash.y, 0, flash.x, flash.y, radius);
                glow.addColorStop(0, `rgba(255,255,255,${alpha})`);
                glow.addColorStop(0.12, hexToRgba(flash.color, alpha * 0.7));
                glow.addColorStop(1, hexToRgba(flash.color, 0));
                ctx.fillStyle = glow;
                ctx.fillRect(flash.x - radius, flash.y - radius, radius * 2, radius * 2);
                ctx.globalAlpha = 1;
            }

            drawBuckets.forEach(colorBuckets => {
                colorBuckets.forEach(bucket => {
                    bucket.trails.length = 0;
                    bucket.heads.length = 0;
                    bucket.cores.length = 0;
                });
            });

            for (let i = sparks.length - 1; i >= 0; i--) {
                const spark = sparks[i];
                spark.previousX = spark.x;
                spark.previousY = spark.y;
                spark.x += spark.vx * step;
                spark.y += spark.vy * step;
                spark.vx *= Math.pow(spark.drag, step);
                spark.vy = spark.vy * Math.pow(spark.drag, step) + spark.gravity * step;
                spark.life -= elapsed / spark.duration;
                if (spark.crackleAt && spark.life < spark.crackleAt) {
                    spark.crackleAt = 0;
                    for (let ember = 0; ember < 3; ember++) {
                        addSpark(
                            spark.x,
                            spark.y,
                            Math.random() * Math.PI * 2,
                            0.45 + Math.random() * 1.1,
                            Math.random() < 0.7 ? spark.colorIndex : 0,
                            360 + Math.random() * 240,
                            0.03,
                            0.965,
                            0.55 + Math.random() * 0.45
                        );
                    }
                }
                if (spark.life <= 0) {
                    sparks.splice(i, 1);
                    continue;
                }
                const band = spark.life > 0.66 ? 0 : spark.life > 0.32 ? 1 : 2;
                const bucket = drawBuckets[spark.colorIndex][band];
                bucket.trails.push(spark.previousX, spark.previousY, spark.x, spark.y);
                const shimmer = spark.twinkles
                    ? 0.76 + Math.sin(now * 0.018 + spark.twinklePhase) * 0.24
                    : 1;
                bucket.heads.push(spark.x, spark.y, spark.size * shimmer);
                if (spark.hasHotCore && spark.life > 0.72) {
                    bucket.cores.push(spark.x, spark.y, spark.size * 0.38);
                }
            }

            for (const star of textStars) {
                star.previousX = star.x;
                star.previousY = star.y;
                const progress = Math.min(1, Math.max(0, (now - star.started - star.delay) / star.duration));
                const easedProgress = progress * progress * (3 - 2 * progress);
                const curve = Math.sin(progress * Math.PI) * star.bend;
                const shimmer = 0.78 + Math.sin(now * 0.018 + star.twinklePhase) * 0.22;
                star.x = star.startX + (star.targetX - star.startX) * easedProgress +
                    star.perpendicularX * curve;
                star.y = star.startY + (star.targetY - star.startY) * easedProgress +
                    star.perpendicularY * curve;
                if (progress === 1) {
                    star.x = star.targetX + Math.sin(now * 0.016 + star.twinklePhase) * 0.45;
                    star.y = star.targetY + Math.cos(now * 0.014 + star.twinklePhase) * 0.45;
                }

                const bucket = drawBuckets[star.colorIndex][0];
                bucket.trails.push(star.previousX, star.previousY, star.x, star.y);
                bucket.heads.push(star.x, star.y, star.size * shimmer);
                if (star.hasHotCore) {
                    bucket.cores.push(star.x, star.y, star.size * 0.42);
                }
            }

            drawGreetingStencil(now);
            ctx.globalAlpha = 1;
            ctx.shadowBlur = 0;
            ctx.lineCap = 'round';
            drawBuckets.forEach((colorBuckets, colorIndex) => {
                colorBuckets.forEach((bucket, band) => {
                    if (!bucket.trails.length) return;
                    ctx.beginPath();
                    for (let point = 0; point < bucket.trails.length; point += 4) {
                        ctx.moveTo(bucket.trails[point], bucket.trails[point + 1]);
                        ctx.lineTo(bucket.trails[point + 2], bucket.trails[point + 3]);
                    }
                    ctx.strokeStyle = palette[colorIndex];
                    ctx.globalAlpha = alphaLevels[band] * 0.18;
                    ctx.lineWidth = band === 2 ? 2 : 3.2;
                    ctx.stroke();
                    ctx.globalAlpha = alphaLevels[band];
                    ctx.lineWidth = band === 2 ? 0.8 : 1.2;
                    ctx.stroke();

                    ctx.beginPath();
                    for (let point = 0; point < bucket.heads.length; point += 3) {
                        ctx.moveTo(bucket.heads[point] + bucket.heads[point + 2], bucket.heads[point + 1]);
                        ctx.arc(
                            bucket.heads[point],
                            bucket.heads[point + 1],
                            bucket.heads[point + 2],
                            0,
                            Math.PI * 2
                        );
                    }
                    ctx.fillStyle = palette[colorIndex];
                    ctx.fill();

                    if (bucket.cores.length) {
                        ctx.beginPath();
                        for (let point = 0; point < bucket.cores.length; point += 3) {
                            ctx.moveTo(
                                bucket.cores[point] + bucket.cores[point + 2],
                                bucket.cores[point + 1]
                            );
                            ctx.arc(
                                bucket.cores[point],
                                bucket.cores[point + 1],
                                bucket.cores[point + 2],
                                0,
                                Math.PI * 2
                            );
                        }
                        ctx.fillStyle = '#fff9e8';
                        ctx.globalAlpha = alphaLevels[band] * 0.72;
                        ctx.fill();
                    }
                });
            });

            ctx.globalAlpha = 1;
            ctx.globalCompositeOperation = 'source-over';
            fireworksFrame = requestAnimationFrame(draw);
        }

        fireworksVisibilityHandler = () => {
            if (document.hidden) {
                if (fireworksFrame) cancelAnimationFrame(fireworksFrame);
                fireworksFrame = 0;
            } else if (effectsVisible && canvas.isConnected && !fireworksFrame) {
                lastFrame = 0;
                lastRender = 0;
                fireworksFrame = requestAnimationFrame(draw);
            }
        };
        document.addEventListener('visibilitychange', fireworksVisibilityHandler);
        resizeCanvas();
        fireworksResizeHandler = resizeCanvas;
        window.addEventListener('resize', fireworksResizeHandler, { passive: true });
        fireworksFrame = requestAnimationFrame(draw);
    }

    function spawnParticles(cfg) {
        const count = INTENSITY_MAP[cfg.intensity] || 30;
        const emojis = getEffectEmojis(cfg);

        for (let i = 0; i < count; i++) {
            const el = document.createElement('span');
            el.className = 'gr-fx-particle';
            el.textContent = emojis[Math.floor(Math.random() * emojis.length)] || '✨';

            const size = 12 + Math.random() * 16;
            const left = Math.random() * 100;
            const dur = 6 + Math.random() * 10;
            // Stagger start: random delay 0 to 4s so they don't all drop at once
            const delay = Math.random() * 4;

            el.style.cssText += `
                left: ${left}%;
                font-size: ${size}px;
                animation-duration: ${dur}s;
                animation-delay: ${delay}s;
            `;

            // Remove particle from DOM once it finishes falling
            el.addEventListener('animationend', () => {
                el.remove();
            });

            container.appendChild(el);
        }
    }

    function hideEffects() {
        effectsVisible = false;
        stopFireworks();
        clearGreeting();
        if (toggleBtn) { toggleBtn.classList.add('off'); setToggleLabel(false); }
        if (container && container.parentNode) container.parentNode.removeChild(container);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => setTimeout(init, 500));
    } else {
        setTimeout(init, 500);
    }
})();
