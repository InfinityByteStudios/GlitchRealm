---
slug: how-browser-games-run-html5-canvas-webgl
type: article
title: How Browser Games Run: HTML5, Canvas and WebGL Explained
description: A plain-language explanation of what happens when you press Play on a browser game, and how HTML5, canvas, WebGL and audio APIs fit together.
author: glitchrealm-editorial
published: 2026-12-09
category: Browser Gaming Technology
tags: [HTML5, WebGL, canvas, browser games]
relatedArticles: [webassembly-and-browser-games]
featured: true
---

When you press Play on a browser game there is no installer, no launcher and no download that you have to approve. The game is a web page, and your browser does the job that an operating system and a graphics driver do for an installed game. Understanding the pieces helps you fix problems and explains why some browser games feel instant while others take a moment to start.

## A game is a web page with a loop

At the centre of nearly every browser game is a loop. Many times each second, the game reads input, updates its state — where things are, what has been hit, what the score is — and draws the result. Browsers provide a function for exactly this, `requestAnimationFrame`, which asks the browser to call your code just before the next screen refresh. That keeps the game in step with your display and lets the browser pause the game when you switch tabs to save power.

The loop is written in JavaScript, or in another language that has been compiled to run in the browser. The page around it is ordinary HTML and CSS: a frame to hold the game, perhaps a menu or a pause button, and the text that explains the controls.

## Two ways to draw

Browsers offer a drawing surface called the canvas element, and two main ways to draw on it.

**2D canvas** provides drawing commands for shapes, images and text. It is simple, widely supported and well suited to puzzle games, card games, platformers and arcade games. Most of the work happens on the CPU, with the browser handing the finished picture to the graphics hardware.

**WebGL** gives a game access to the graphics processor through the same programming model used by many installed games. It is used for 3D worlds and for 2D games that need to draw many thousands of objects. Because it uses the GPU, it can be much faster than 2D canvas for heavy scenes, but it depends on your graphics hardware and drivers working well with the browser.

A newer interface called WebGPU exposes more modern graphics hardware features. Support varies between browsers and devices, so many games still rely on WebGL.

## Sound, input and storage

Other browser features cover the rest of a game:

- **Audio.** The Web Audio API mixes and plays sounds and music. Browsers generally refuse to play audio until you have interacted with the page, which is why many games begin with a "click to start" screen.
- **Input.** Keyboard, mouse, touch and gamepad events are all delivered to the page. The Gamepad API lets a controller work without a driver in many browsers.
- **Storage.** Games can keep settings and progress in your browser using local storage or IndexedDB. That data stays on your device unless the game also sends it to a server, and clearing site data removes it.

## Why performance varies

Because the game shares your browser with everything else, performance depends on more than the game. A heavy 3D scene can slow a laptop that is also running a dozen tabs. A browser with hardware acceleration switched off draws everything on the CPU, which makes WebGL games slow. A phone that has been running for a long time may throttle itself to avoid overheating.

If a game stutters, the usual fixes are to close other tabs, turn on hardware acceleration, and play in a smaller window. The [low-end performance guide](/guides/low-end-performance) covers each step in order.

## Why this matters for players

Because games are web pages, they run the same way on any device with a capable browser, they start quickly and they need nothing installed. The trade-off is that they live inside the browser's rules: they cannot reach into your computer the way an installed program can, and they depend on your browser being reasonably recent. For developers, the same rules mean one version of a game can reach desktop and phone players. If you make games, the [submission guide](/guides/submit-a-game) explains what is needed to publish one on GlitchRealm.

## Key points

- A browser game is a web page that runs a loop: read input, update state, draw.
- 2D canvas suits simple and moderate scenes; WebGL uses the GPU for demanding ones.
- Audio usually waits for your first click, and saved progress usually lives in your browser.
- Most performance problems come from the browser environment, not the game alone.
