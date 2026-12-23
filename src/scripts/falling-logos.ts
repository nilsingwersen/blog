import Matter from 'matter-js';
import { watchTilt, type Vector } from './tilt';

const { Bodies, Body, Composite, Constraint, Engine, Events, Query } = Matter;

interface Options {
	/** Elements that fall. They stay in the DOM where they are and only get moved visually. */
	logos: HTMLElement[];
	/** Logos come to rest on the top edge of this element. */
	ground: HTMLElement;
	/** Sticky header. When the phone is held upside down, logos stop at its bottom edge. */
	header: HTMLElement | null;
	/** Selector for elements the logos bounce off. */
	obstacles: string;
}

interface Logo {
	el: HTMLElement;
	body: Matter.Body;
	home: { x: number; y: number; angle: number };
	/** Time at which the logo lets go of its home position. */
	releaseAt: number;
	/** Steps since the logo last fell freely. */
	stuck: number;
	/** Side to slide off an obstacle: -1, 1, or 0 when not touching one. */
	slide: number;
	/** Passes through obstacles, so a logo never stays on top of the content. */
	ghost: boolean;
	touching: boolean;
	/** Where the logo was when it last moved noticeably. */
	seen: { x: number; y: number; angle: number };
}

const STEP = 1000 / 120;
const GRAVITY = 1.8;
const TOP_THRESHOLD = 24;
const MAX_SPEED = 32;
/** How long a logo may rest on an obstacle before it slips through. */
const STUCK_STEPS = 50;
const WALL = 400;
/** Keeps rotated corners from poking over the edge of the screen. */
const EDGE = 6;
const FRICTION = 0.5;
/** While the phone is tilted: slippery enough to slide around at a slight angle. */
const TILT_FRICTION = 0.02;
/** How long after the last change of angle the logos may slide around freely. */
const TILT_CALM_DOWN = 2000;

const LOGO = 0x0002;
const OBSTACLE = 0x0004;
const BOUNDS = 0x0008;
const CEILING = 0x0010;

const clamp = (value: number, limit: number) => Math.max(-limit, Math.min(limit, value));
/** Smallest signed rotation that is equivalent to `angle`. */
const wrap = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));

/** One box per rendered line of text, in page coordinates. */
function textBoxes(el: Element) {
	const range = document.createRange();
	range.selectNodeContents(el);
	return [...range.getClientRects()].filter((box) => box.width > 0 && box.height > 0);
}

export function startFallingLogos({ logos: elements, ground, header, obstacles: selector }: Options) {
	const engine = Engine.create({ gravity: { x: 0, y: GRAVITY }, positionIterations: 8 });
	const { world } = engine;

	let logos: Logo[] = [];
	let obstacles: Matter.Body[] = [];
	let floor: Matter.Body;
	let ceiling: Matter.Body;
	let floorY = 0;
	let ceilingY = 0;
	let groundY = 0;
	let homeBottom = 0;
	let pageSize = '';

	let drag: { logo: Logo; constraint: Matter.Constraint } | null = null;
	let atTop = scrollY < TOP_THRESHOLD;
	/** Logos are in, or on their way to, their place in the list. */
	let resting = atTop;
	/** Gravity follows the phone. */
	let tilting = false;
	/** The last noticeable change of angle, and when it happened. */
	let lastTilt = { x: 0, y: 1, time: -Infinity };
	let frame = 0;
	let lastTime = 0;
	let lastMotion = 0;

	const measurePage = () => `${document.body.offsetWidth}x${document.body.offsetHeight}`;

	/** Reads the layout and rebuilds the world. Logos keep their position and momentum. */
	function build() {
		endDrag();
		Composite.clear(world, false);
		pageSize = measurePage();
		const width = document.documentElement.clientWidth;
		const previous = new Map(logos.map((logo) => [logo.el, logo]));

		groundY = ground.getBoundingClientRect().top + scrollY;

		const fixed = { isStatic: true, friction: 0.7 };
		const bounds = { ...fixed, collisionFilter: { category: BOUNDS, mask: LOGO } };
		const wall = (x: number) =>
			Bodies.rectangle(x, groundY / 2, WALL, groundY * 6, { ...bounds, friction: 0 });
		floor = Bodies.rectangle(width / 2, groundY + WALL / 2, width * 3, WALL, bounds);
		ceiling = Bodies.rectangle(width / 2, -WALL / 2, width * 3, WALL, {
			...fixed,
			collisionFilter: { category: CEILING, mask: LOGO },
		});

		obstacles = [...document.querySelectorAll(selector)].flatMap((el) => {
			const options = { ...fixed, collisionFilter: { category: OBSTACLE, mask: LOGO } };
			if (el.matches('img')) {
				const box = el.getBoundingClientRect();
				const [x, y] = [box.left + box.width / 2, box.top + scrollY + box.height / 2];
				return [Bodies.circle(x, y, box.width / 2, options)];
			}
			const boxes = el.matches('.button') ? [el.getBoundingClientRect()] : textBoxes(el);
			return boxes.map((box) =>
				Bodies.rectangle(
					box.left + box.width / 2,
					box.top + scrollY + box.height / 2,
					box.width,
					box.height,
					options,
				),
			);
		});

		logos = elements.map((el) => {
			// offset* ignores the transforms we apply, so this is always the resting place.
			const parent = (el.offsetParent ?? document.body).getBoundingClientRect();
			const style = getComputedStyle(el);
			const home = {
				x: parent.left + el.offsetLeft + el.offsetWidth / 2,
				y: parent.top + scrollY + el.offsetTop + el.offsetHeight / 2,
				angle: (parseFloat(style.getPropertyValue('--tilt')) * Math.PI) / 180 || 0,
			};
			const old = resting ? undefined : previous.get(el);
			const inset = el.offsetWidth / 2 + EDGE;
			const body = Bodies.rectangle(
				old ? Math.max(inset, Math.min(old.body.position.x, width - inset)) : home.x,
				old ? Math.min(old.body.position.y, groundY - el.offsetHeight / 2) : home.y,
				el.offsetWidth,
				el.offsetHeight,
				{
					chamfer: { radius: parseFloat(style.borderTopLeftRadius) || 0 },
					restitution: 0.35,
					friction: tilting ? TILT_FRICTION : FRICTION,
					frictionAir: 0.012,
					density: 0.002,
					collisionFilter: { category: LOGO, mask: 0 },
				},
			);
			Body.setAngle(body, old ? old.body.angle : home.angle);
			if (old) Body.setVelocity(body, old.body.velocity);
			return {
				el,
				body,
				home,
				releaseAt: old?.releaseAt ?? 0,
				stuck: 0,
				slide: 0,
				ghost: false,
				touching: false,
				seen: home,
			};
		});
		homeBottom = Math.max(...logos.map(({ el, home }) => home.y + el.offsetHeight));
		moveBounds();

		Composite.add(world, [
			floor,
			ceiling,
			wall(EDGE - WALL / 2),
			wall(width - EDGE + WALL / 2),
			...obstacles,
			...logos.map((logo) => logo.body),
		]);
	}

	/**
	 * The floor is the lowest point the visitor has seen, until the logos return to their list.
	 * It never sits above the home of a logo, which can be below the fold on phones.
	 */
	function moveBounds() {
		const lowest = Math.max(scrollY + innerHeight, homeBottom, resting ? 0 : floorY);
		floorY = Math.min(lowest, groundY);
		Body.setPosition(floor, { x: floor.position.x, y: floorY + WALL / 2 });
		ceilingY = scrollY + (header?.offsetHeight ?? 0);
		Body.setPosition(ceiling, { x: ceiling.position.x, y: ceilingY - WALL / 2 });
	}

	/** Remember which logos touch something, and on which side of an obstacle they are. */
	Events.on(engine, 'collisionActive', ({ pairs }) => {
		for (const { bodyA, bodyB } of pairs) {
			const obstacle = [bodyA, bodyB].find((body) => body.collisionFilter.category === OBSTACLE);
			for (const logo of logos) {
				if (logo.body !== bodyA && logo.body !== bodyB) continue;
				logo.touching = true;
				if (obstacle) logo.slide ||= logo.body.position.x < obstacle.position.x ? -1 : 1;
			}
		}
	});

	/** Let go one by one, each with a little spin of its own. */
	function release(now: number) {
		resting = false;
		for (const logo of logos) {
			logo.releaseAt = now + Math.random() * 350;
			logo.stuck = 0;
			Body.setVelocity(logo.body, { x: (Math.random() - 0.5) * 7, y: -Math.random() * 3 });
			Body.setAngularVelocity(logo.body, (Math.random() - 0.5) * 0.12);
		}
	}

	function flyHome({ body, home }: Logo) {
		body.collisionFilter.mask = 0;
		// Cancel gravity, then pull towards the home position like a soft spring.
		body.force.x -= body.mass * engine.gravity.x * engine.gravity.scale;
		body.force.y -= body.mass * engine.gravity.y * engine.gravity.scale;
		Body.setVelocity(body, {
			x: body.velocity.x * 0.88 + (home.x - body.position.x) * 0.012,
			y: body.velocity.y * 0.88 + (home.y - body.position.y) * 0.012,
		});
		Body.setAngularVelocity(
			body,
			body.angularVelocity * 0.88 + wrap(home.angle - body.angle) * 0.012,
		);
	}

	function fall(logo: Logo, now: number) {
		const { body, touching } = logo;
		const overlapping = Query.collides(body, obstacles).length > 0;
		const wasSolid = body.collisionFilter.mask !== 0;
		logo.touching = false;

		// Logos that start inside an obstacle, get stuck on one, or lag behind above the visible
		// area slip through. They turn solid again once they fall freely, so contact that comes
		// and goes can't trap them.
		const outOfView = body.position.y < ceilingY;
		if (Math.abs(body.velocity.y) < 1) logo.stuck++;
		if (Math.abs(body.velocity.y) > 4 && !touching) logo.stuck = 0;
		if (outOfView || logo.stuck > STUCK_STEPS || (overlapping && !wasSolid)) logo.ghost = true;
		else if (!overlapping && logo.stuck === 0) logo.ghost = false;
		body.collisionFilter.mask =
			LOGO | BOUNDS | (logo.ghost ? 0 : OBSTACLE) | (tilting && !outOfView ? CEILING : 0);

		// However the phone is held, logos above the visible area come down into view.
		if (outOfView && engine.gravity.y < GRAVITY) {
			body.force.y += body.mass * (GRAVITY - engine.gravity.y) * engine.gravity.scale;
		}

		if (!overlapping || logo.ghost) {
			logo.slide = 0;
		} else if (logo.slide && body.speed < 2) {
			Body.setVelocity(body, { x: logo.slide * 2, y: body.velocity.y });
		}

		const slow = body.speed < 0.6 && body.angularSpeed < 0.003;
		if (touching && !logo.slide && slow && now - lastTilt.time > TILT_CALM_DOWN) {
			// Take the jitter out of resting logos, but let leaning ones topple at full speed.
			Body.setVelocity(body, { x: body.velocity.x * 0.8, y: body.velocity.y * 0.8 });
			Body.setAngularVelocity(body, body.angularVelocity * 0.8);
		} else if (body.speed > 1.5) {
			// Turn upright on the way down, so the logos stay recognisable.
			Body.setAngularVelocity(body, body.angularVelocity * 0.98 - wrap(body.angle) * 0.004);
		}
		if (body.speed > MAX_SPEED) {
			Body.setVelocity(body, {
				x: clamp(body.velocity.x, MAX_SPEED),
				y: clamp(body.velocity.y, MAX_SPEED),
			});
		}
	}

	function step(now: number) {
		for (const logo of logos) {
			if (logo === drag?.logo) logo.body.collisionFilter.mask = BOUNDS;
			else if (resting || now < logo.releaseAt) flyHome(logo);
			else fall(logo, now);
		}
		Engine.update(engine, STEP);
	}

	/** Ignores the slow creep of logos that lean on each other, so the pile can go to sleep. */
	function hasMoved() {
		let moved = false;
		for (const logo of logos) {
			const { position, angle } = logo.body;
			const { seen } = logo;
			if (
				Math.hypot(position.x - seen.x, position.y - seen.y) < 6 &&
				Math.abs(angle - seen.angle) < 0.08
			) {
				continue;
			}
			logo.seen = { x: position.x, y: position.y, angle };
			moved = true;
		}
		return moved;
	}

	function draw() {
		for (const { el, body, home } of logos) {
			el.style.translate = `${(body.position.x - home.x).toFixed(2)}px ${(body.position.y - home.y).toFixed(2)}px`;
			el.style.rotate = `${body.angle.toFixed(4)}rad`;
		}
	}

	function tick(now: number) {
		const wasAtTop = atTop;
		atTop = scrollY < TOP_THRESHOLD;
		if (atTop && !wasAtTop) resting = true;
		if (!atTop && resting) release(now);
		moveBounds();

		// Catch up with real time, but never by more than a few frames.
		const elapsed = Math.min(now - lastTime, 50);
		const steps = Math.floor(elapsed / STEP);
		lastTime = elapsed === 50 ? now : lastTime + steps * STEP;
		for (let i = 0; i < steps; i++) step(now);
		draw();

		if (drag || hasMoved()) lastMotion = now;
		// Go to sleep once everything has settled. Scrolling, dragging or tilting wakes it up.
		frame = now - lastMotion < 600 ? requestAnimationFrame(tick) : 0;
	}

	function wake() {
		lastMotion = performance.now();
		if (frame) return;
		lastTime = lastMotion;
		frame = requestAnimationFrame(tick);
	}

	function tilt(gravity: Vector) {
		if (!tilting) {
			tilting = true;
			for (const { body } of logos) body.friction = TILT_FRICTION;
		}
		// Smooth out sensor noise and shaky hands.
		engine.gravity.x += (gravity.x * GRAVITY - engine.gravity.x) * 0.25;
		engine.gravity.y += (gravity.y * GRAVITY - engine.gravity.y) * 0.25;
		if (resting || Math.hypot(gravity.x - lastTilt.x, gravity.y - lastTilt.y) < 0.05) return;
		lastTilt = { ...gravity, time: performance.now() };
		wake();
	}

	function endDrag() {
		if (!drag) return;
		Composite.remove(world, drag.constraint);
		drag = null;
	}

	function startDrag(event: PointerEvent, el: HTMLElement) {
		// Touch stays reserved for scrolling.
		if (event.pointerType === 'touch' || event.button !== 0) return;
		const logo = logos.find((candidate) => candidate.el === el);
		if (!logo) return;
		event.preventDefault();
		el.setPointerCapture(event.pointerId);

		const { body } = logo;
		const constraint = Constraint.create({
			pointA: { x: event.pageX, y: event.pageY },
			bodyB: body,
			pointB: { x: event.pageX - body.position.x, y: event.pageY - body.position.y },
			length: 0,
			stiffness: 0.12,
			damping: 0.08,
		});
		drag = { logo, constraint };
		Composite.add(world, constraint);

		const move = (e: PointerEvent) => {
			constraint.pointA = { x: e.pageX, y: e.pageY };
			wake();
		};
		el.addEventListener('pointermove', move);
		el.addEventListener(
			'lostpointercapture',
			() => {
				el.removeEventListener('pointermove', move);
				endDrag();
				wake();
			},
			{ once: true },
		);
		wake();
	}

	build();
	for (const el of elements) el.addEventListener('pointerdown', (event) => startDrag(event, el));
	elements[0]?.parentElement?.setAttribute('data-live', '');
	addEventListener('scroll', wake, { passive: true });
	addEventListener('resize', wake, { passive: true });

	watchTilt({
		triggers: elements,
		onTilt: tilt,
		onUnlock: () => {
			// Show right away that something changed, even at the top of the page.
			if (resting) release(performance.now());
			wake();
		},
	});

	let rebuildTimer = 0;
	new ResizeObserver(() => {
		clearTimeout(rebuildTimer);
		rebuildTimer = window.setTimeout(() => {
			if (pageSize === measurePage()) return;
			build();
			wake();
		}, 150);
	}).observe(document.body);

	wake();
}
