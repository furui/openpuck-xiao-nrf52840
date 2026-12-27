import { describe, expect, it } from 'vitest';
import { buildBlob, LIVE_V17 } from '../fixtures';
import { parseBlob } from '../blob';

describe('parseBlob', () => {
	const s = parseBlob(buildBlob());

	it('decodes the headline device state', () => {
		expect(s.protocol).toBe(17);
		expect(s.mode).toBe(5);
		expect(s.modeName).toBe('PS5 DualSense');
		expect(s.build).toEqual({ id: '0.9.31', dirty: false });
		expect(s.link).toEqual({ up: true, slot: 0, battery: 93, rssi: 43 });
	});

	it('decodes the link rates', () => {
		expect(s.rates.polls).toBe(LIVE_V17.polls);
		expect(s.rates.delivered).toBe(LIVE_V17.delivered);
		expect(s.rates.norx).toBe(4);
		expect(s.rates.relay).toBe(0);
	});

	it('reads the loop as running when the stall is under the 200ms threshold', () => {
		expect(s.loop.stalled).toBe(false);
		expect(s.loop.stage).toBe('rflink');
		expect(s.loop.worstStage).toBe('rflink');
		expect(s.loop.usbdStackWords).toBe(97);
		expect(s.loop.pollIntendedUs).toBe(4000);
	});

	it('flags a stall at or above 200ms', () => {
		const p = buildBlob();
		p[128] = 5; // 5 * 40ms = 200ms
		const stalled = parseBlob(p);
		expect(stalled.loop.stalled).toBe(true);
		expect(stalled.loop.stallMs).toBe(200);
	});

	it('treats xtal on both clocks as healthy', () => {
		expect(s.clock).toMatchObject({ lf: 'xtal', hf: 'xtal', usPerMs: 1000, lfBad: false, hfBad: false });
	});

	it('flags an RC-oscillator fallback and a drifting tick', () => {
		const p = buildBlob();
		p[122] = 1; // LF fell back to RC
		p[124] = 0xd0;
		p[125] = 0x03; // 976 us/ms
		const bad = parseBlob(p);
		expect(bad.clock).toMatchObject({ lf: 'RC', lfBad: true, usPerMsBad: true });
	});

	it('classifies a reboot as a non-fault reset', () => {
		expect(s.reset).toMatchObject({ code: 6, name: 'reboot', isFault: false, hangStageName: null });
	});

	it('classifies a watchdog hang as a fault and names the stuck stage', () => {
		const p = buildBlob();
		p[109] = 3; // watchdog (hang)
		p[126] = 5; // hung in haptic
		const crash = parseBlob(p);
		expect(crash.reset).toMatchObject({ name: 'watchdog (hang)', isFault: true, hangStageName: 'haptic' });
	});

	it('gates panel updates off below v15', () => {
		const p = buildBlob();
		p[0] = 14;
		expect(parseBlob(p).caps.panelUpdate).toBe(false);
		p[0] = 15;
		expect(parseBlob(p).caps.panelUpdate).toBe(true);
	});

	it('gates the Joy-Con 2 cap at v23', () => {
		const p = buildBlob();
		p[0] = 22;
		expect(parseBlob(p).caps.joycon2).toBe(false);
		p[0] = 23;
		expect(parseBlob(p).caps.joycon2).toBe(true);
	});

	it('gates the console-wake cap at v24 and parses its fields', () => {
		// v24 declared but a v17-length payload: the wake bytes are absent.
		const shortP = buildBlob();
		shortP[0] = 24;
		const capped = parseBlob(shortP);
		expect(capped.caps.wake).toBe(false);
		expect(capped.wake).toEqual({ registered: false, enabled: false, state: 0 });

		// Full v24 payload: registered / unlocking / enabled.
		const p = new Uint8Array(198);
		p.set(buildBlob());
		p[0] = 24;
		p[195] = 1;
		p[196] = 2;
		p[197] = 1;
		expect(parseBlob(p)).toMatchObject({
			caps: { wake: true },
			wake: { registered: true, enabled: true, state: 2 },
		});
	});

	it('gates the post-v17 features off on a v17 puck', () => {
		expect(s.caps).toMatchObject({
			panelUpdate: true,
			lizard: true,
			typeConfig: true,
			slots: true,
			slotStats: true,
			dpadChords: false,
			gyroMap: false,
			padStick: false,
			rumble: false,
			modeLed: false,
			board: false,
		});
	});

	it('falls back to firmware defaults for gated-off settings', () => {
		expect(s.chords.face).toEqual([3, 1, 4]);
		expect(s.chords.dpad).toEqual([9, 8, 7, 2]);
		expect(s.rumbleShaping.scalePct).toBe(200);
		expect(s.gyroLegacy).toBe(false);
		expect(s.modeLed).toBe(true);
		expect(s.appBase).toBe(0x26000);
	});

	it('reports only the bonded slot and its own counters', () => {
		expect(s.bondedCount).toBe(1);
		expect(s.slots[0]).toMatchObject({ up: true, battery: 93, rssi: 43 });
		expect(s.slots[0]?.stats).toMatchObject({ polls: 250, f1: 246, norx: 4 });
		expect(s.slots.slice(1)).toEqual([null, null, null]);
	});

	it('decodes signed IMU axes and their magnitude', () => {
		expect(s.imu).toEqual({ ax: 107, ay: -2371, az: 16323, magnitude: 16495 });
	});

	it('reads every per-type config block', () => {
		expect(s.types).toHaveLength(4);
		expect(s.types[0]).toMatchObject({ back: [5, 6, 7, 8], qam: 1, abSwap: false, padHaptics: true, rumble: true });
	});
});

/** A v17 fixture extended to a newer payload length with selected bytes patched. */
function extendedBlob(protocol: number, length: number, patch: Record<number, number> = {}): Uint8Array {
	const p = new Uint8Array(length);
	p.set(buildBlob());
	p[0] = protocol;
	for (const [k, v] of Object.entries(patch)) p[Number(k)] = v;
	return p;
}

describe('parseBlob XIAO board fields', () => {
	it('decodes the v25 board byte and mode-LED toggle', () => {
		const s = parseBlob(extendedBlob(25, 200, { 198: 0, 199: 0x27 }));
		expect(s.protocol).toBe(25);
		expect(s.caps).toMatchObject({ modeLed: true, board: true });
		expect(s.modeLed).toBe(false);
		expect(s.appBase).toBe(0x27000);
	});

	it('maps the 0x26 board byte to the Pro Micro/Feather base', () => {
		const s = parseBlob(extendedBlob(25, 200, { 198: 1, 199: 0x26 }));
		expect(s.modeLed).toBe(true);
		expect(s.appBase).toBe(0x26000);
	});

	it('decodes the legacy fork v24 layout', () => {
		const s = parseBlob(extendedBlob(24, 197, { 195: 0, 196: 0x27 }));
		expect(s.caps).toMatchObject({ modeLed: true, board: true, wake: false });
		expect(s.modeLed).toBe(false);
		expect(s.appBase).toBe(0x27000);
	});

	it('does not mistake upstream v24 wake blobs for the legacy fork layout', () => {
		const p = extendedBlob(24, 198, { 195: 1, 196: 2, 197: 1 });
		const s = parseBlob(p);
		expect(s.caps).toMatchObject({ wake: true, modeLed: false, board: false });
		expect(s.modeLed).toBe(true);
		expect(s.appBase).toBe(0x26000);
		expect(s.wake).toEqual({ registered: true, enabled: true, state: 2 });
	});

	it('decodes legacy fork v23 mode-LED without the board byte', () => {
		const s = parseBlob(extendedBlob(23, 196, { 195: 0 }));
		expect(s.caps).toMatchObject({ modeLed: true, board: false });
		expect(s.modeLed).toBe(false);
		expect(s.appBase).toBe(0x26000);
	});

	it('recognizes the pre-rebase v19 XIAO layout', () => {
		const s = parseBlob(extendedBlob(19, 182, { 180: 0, 181: 0x27 }));
		expect(s.caps).toMatchObject({ modeLed: true, board: true });
		expect(s.modeLed).toBe(false);
		expect(s.appBase).toBe(0x27000);

		const feather = parseBlob(extendedBlob(19, 182, { 180: 1, 181: 0x26 }));
		expect(feather.caps).toMatchObject({ modeLed: true, board: true });
		expect(feather.modeLed).toBe(true);
		expect(feather.appBase).toBe(0x26000);
	});

	it('only treats a 182-byte v19 payload with a board byte as the legacy layout', () => {
		expect(parseBlob(extendedBlob(19, 179)).caps.modeLed).toBe(false);
		expect(parseBlob(extendedBlob(19, 182, { 181: 0x35 })).caps.board).toBe(false);
	});
});
