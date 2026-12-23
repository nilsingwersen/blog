export interface Vector {
	x: number;
	y: number;
}

interface Options {
	/** On iOS, tapping one of these asks for permission to read the motion sensors. */
	triggers: HTMLElement[];
	/** Called once if a tap on a trigger turned the sensors on. */
	onUnlock: () => void;
	/** Gravity in screen coordinates (x to the right, y down), at most 1 long. */
	onTilt: (gravity: Vector) => void;
}

/** Full gravity is reached well before the phone is upright, as nobody holds it like that. */
const GAIN = 1.5;
/** Exaggerate sideways tilt, because the pile fills most of a narrow screen. */
const SIDEWAYS_GAIN = 2.2;
/** A phone lying flat has no "down", so gently pull towards the bottom of the screen. */
const FLAT_PULL = 0.35;

const radians = (degrees: number) => (degrees * Math.PI) / 180;

export function gravityFromOrientation(beta: number, gamma: number, screenAngle: number): Vector {
	const [b, g, a] = [beta, gamma, screenAngle].map(radians);
	// Gravity as the device feels it: x points to its right edge, y to its top edge.
	const deviceX = Math.cos(b) * Math.sin(g);
	const deviceY = -Math.sin(b);
	// Account for the page being rotated when the phone is held sideways.
	const right = deviceX * Math.cos(a) - deviceY * Math.sin(a);
	const down = -deviceY * Math.cos(a) - deviceX * Math.sin(a);

	const x = right * SIDEWAYS_GAIN;
	const y = (down + Math.max(0, FLAT_PULL - Math.hypot(right, down))) * GAIN;
	const length = Math.max(1, Math.hypot(x, y));
	return { x: x / length, y: y / length };
}

export function watchTilt({ triggers, onUnlock, onTilt }: Options) {
	if (!('DeviceOrientationEvent' in window) || !matchMedia('(pointer: coarse)').matches) return;

	const listen = () =>
		addEventListener('deviceorientation', ({ beta, gamma }) => {
			if (beta === null || gamma === null) return;
			// Deprecated, but every phone has it, and WebKit's screen.orientation.angle can be off.
			const screenAngle = window.orientation ?? screen.orientation?.angle ?? 0;
			onTilt(gravityFromOrientation(beta, gamma, screenAngle));
		});

	// Only iOS has this method, and it only works in response to a tap.
	const sensors = DeviceOrientationEvent as unknown as {
		requestPermission?: () => Promise<'granted' | 'denied'>;
	};
	if (!sensors.requestPermission) {
		listen();
		return;
	}

	const ask = async () => {
		for (const el of triggers) el.removeEventListener('click', ask);
		const answer = await sensors.requestPermission?.().catch(() => 'denied');
		if (answer !== 'granted') return;
		listen();
		onUnlock();
	};
	for (const el of triggers) el.addEventListener('click', ask);
}
