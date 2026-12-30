'use strict';

const Gio = imports.gi.Gio;
const GLib = imports.gi.GLib;
const Cvc = imports.gi.Cvc;
const {
    parseCpu, cpuPercent, parseMemDetails, pushHistory, clamp,
    parseNetDev, netRate, busiestIface, pushSample,
} = require('./logic');

const PROC_INTERVAL_SEC = 1;
const CPU_HISTORY = 60;
const NET_HISTORY = 60;
const DISK_INTERVAL_SEC = 30;

class SysInfo {
    constructor(onChange) {
        this._onChange = onChange;
        this._cancellable = new Gio.Cancellable();
        this._decoder = new TextDecoder('utf-8');
        this._destroyed = false;
        this._statFile = Gio.File.new_for_path('/proc/stat');
        this._memFile = Gio.File.new_for_path('/proc/meminfo');
        this._rootFile = Gio.File.new_for_path('/');
        this._netFile = Gio.File.new_for_path('/proc/net/dev');
        this._prevNet = null;
        this._prevNetUs = 0;
        this._prevCpu = null;
        this._procTimerId = 0;
        this._diskTimerId = 0;

        this.data = {
            cpu: 0,
            cpuHistory: new Array(CPU_HISTORY).fill(0),
            ram: 0,
            ramHistory: new Array(CPU_HISTORY).fill(0),
            ramUsedGb: 0,
            ramTotalGb: 0,
            diskFreeBytes: 0,
            diskTotalBytes: 0,
            diskUsedPct: 0,
            volume: 0.7,
            muted: false,
            volumeReady: false,
            netOnline: true,
            netRx: 0,
            netTx: 0,
            netIface: '',
            netWireless: false,
            netKind: 'Ethernet',
            sinkName: '',
            // 40 samples of {rx, tx} in B/s (oldest first) + flat arrays for charts.
            netHistory: new Array(NET_HISTORY).fill(null).map(() => ({ rx: 0, tx: 0 })),
            netRxHistory: new Array(NET_HISTORY).fill(0),
            netTxHistory: new Array(NET_HISTORY).fill(0),
            batteryPct: null,
            batteryCharging: false,
        };

        this._mixer = null;
        this._sink = null;
        this._sinkSigIds = [];
        this._mixerSigIds = [];
        this._initMixer();
    }

    start() {
        this._sampleProc();
        this._sampleDisk();
        this._sampleNetAndBattery();
        this._procTimerId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT, PROC_INTERVAL_SEC, () => {
                if (this._destroyed) {
                    return GLib.SOURCE_REMOVE;
                }
                this._sampleProc();
                this._sampleNetAndBattery();
                return GLib.SOURCE_CONTINUE;
            }
        );
        this._diskTimerId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT, DISK_INTERVAL_SEC, () => {
                if (this._destroyed) {
                    return GLib.SOURCE_REMOVE;
                }
                this._sampleDisk();
                return GLib.SOURCE_CONTINUE;
            }
        );
    }

    _readAsync(file, onText) {
        file.load_contents_async(this._cancellable, (f, res) => {
            if (this._destroyed || this._cancellable.is_cancelled()) {
                return;
            }
            try {
                const [ok, bytes] = f.load_contents_finish(res);
                if (ok && bytes) {
                    onText(this._decoder.decode(bytes));
                }
            } catch (_e) {
                // Missing sysfs/proc file is non-fatal.
            }
        });
    }

    _sampleProc() {
        this._readAsync(this._statFile, (text) => {
            const cur = parseCpu(text);
            if (!cur) {
                return;
            }
            if (this._prevCpu) {
                this.data.cpu = cpuPercent(this._prevCpu, cur);
                this.data.cpuHistory = pushHistory(this.data.cpuHistory, this.data.cpu, CPU_HISTORY);
            }
            this._prevCpu = cur;
            this._emit();
        });
        this._readAsync(this._memFile, (text) => {
            const mem = parseMemDetails(text);
            this.data.ram = mem.percent;
            this.data.ramHistory = pushHistory(this.data.ramHistory, mem.percent, CPU_HISTORY);
            this.data.ramUsedGb = mem.usedGb;
            this.data.ramTotalGb = mem.totalGb;
            this._emit();
        });
        this._readAsync(this._netFile, (text) => {
            const cur = parseNetDev(text);
            const nowUs = GLib.get_monotonic_time();
            if (this._prevNet) {
                const r = netRate(this._prevNet, cur, (nowUs - this._prevNetUs) / 1e6);
                this.data.netRx = r.rx;
                this.data.netTx = r.tx;
                this.data.netHistory = pushSample(this.data.netHistory, { rx: r.rx, tx: r.tx }, NET_HISTORY);
                this.data.netRxHistory = pushSample(this.data.netRxHistory, r.rx, NET_HISTORY);
                this.data.netTxHistory = pushSample(this.data.netTxHistory, r.tx, NET_HISTORY);
            }
            const iface = busiestIface(cur);
            this.data.netIface = iface;
            this.data.netWireless = /^(wl|wlan|wifi|ath|ra)/.test(iface);
            this.data.netKind = this.data.netWireless ? 'Wi-Fi' : 'Ethernet';
            this._prevNet = cur;
            this._prevNetUs = nowUs;
            this._emit();
        });
    }

    _sampleDisk() {
        this._rootFile.query_filesystem_info_async(
            'filesystem::free,filesystem::size',
            GLib.PRIORITY_DEFAULT,
            this._cancellable,
            (f, res) => {
                if (this._destroyed || this._cancellable.is_cancelled()) {
                    return;
                }
                try {
                    const info = f.query_filesystem_info_finish(res);
                    const free = info.get_attribute_uint64('filesystem::free');
                    const total = info.get_attribute_uint64('filesystem::size');
                    this.data.diskFreeBytes = free;
                    this.data.diskTotalBytes = total;
                    this.data.diskUsedPct = total > 0
                        ? clamp(Math.round(((total - free) / total) * 100), 0, 100)
                        : 0;
                    this._emit();
                } catch (_e) {
                    // Ignore filesystem query errors.
                }
            }
        );
    }

    _sampleNetAndBattery() {
        const netMon = Gio.NetworkMonitor.get_default();
        if (netMon) {
            this.data.netOnline = Boolean(netMon.get_network_available());
        }
        const batPath = '/sys/class/power_supply/BAT0/capacity';
        if (GLib.file_test(batPath, GLib.FileTest.EXISTS)) {
            this._readAsync(Gio.File.new_for_path(batPath), (txt) => {
                const n = parseInt(txt.trim(), 10);
                if (Number.isFinite(n)) {
                    this.data.batteryPct = clamp(n, 0, 100);
                    this._emit();
                }
            });
            const statusFile = Gio.File.new_for_path('/sys/class/power_supply/BAT0/status');
            this._readAsync(statusFile, (txt) => {
                this.data.batteryCharging = /charging/i.test(txt);
                this._emit();
            });
        }
    }

    _initMixer() {
        try {
            this._mixer = new Cvc.MixerControl({ name: 'Smooth Pro Volume' });
            this._mixerSigIds.push(this._mixer.connect('state-changed', (_m, state) => {
                if (state === Cvc.MixerControlState.READY) {
                    this._bindSink(this._mixer.get_default_sink());
                }
            }));
            this._mixerSigIds.push(this._mixer.connect('default-sink-changed', () => {
                this._bindSink(this._mixer.get_default_sink());
            }));
            this._outputs = new Set();
            this._mixerSigIds.push(this._mixer.connect('output-added', (_m, id) => this._outputs.add(id)));
            this._mixerSigIds.push(this._mixer.connect('output-removed', (_m, id) => this._outputs.delete(id)));
            this._mixerSigIds.push(this._mixer.connect('active-output-update', (_m, id) => {
                this._outputId = id;
                this._emit();
            }));
            this._mixer.open();
        } catch (_e) {
            this._mixer = null;
        }
    }

    _unbindSink() {
        if (this._sink) {
            for (const id of this._sinkSigIds) {
                try {
                    this._sink.disconnect(id);
                } catch (_e) {
                    // Already gone.
                }
            }
        }
        this._sinkSigIds = [];
        this._sink = null;
    }

    _bindSink(sink) {
        if (this._destroyed) {
            return;
        }
        this._unbindSink();
        this._sink = sink || null;
        if (!this._sink) {
            this.data.volumeReady = false;
            return;
        }
        this._syncSinkState();
        this._sinkSigIds.push(this._sink.connect('notify::volume', () => this._syncSinkState()));
        this._sinkSigIds.push(this._sink.connect('notify::is-muted', () => this._syncSinkState()));
    }

    _syncSinkState() {
        if (!this._sink || !this._mixer) {
            return;
        }
        const max = this._mixer.get_vol_max_norm() || 65536;
        this.data.volume = clamp(this._sink.get_volume() / max, 0, 1);
        this.data.muted = Boolean(this._sink.get_is_muted());
        this.data.sinkName = this._sink.get_description() || '';
        this.data.volumeReady = true;
        this._emit();
    }

    // Sound outputs to choose from: [{id, name, on}]
    outputs() {
        if (!this._mixer) {
            return [];
        }
        return [...(this._outputs || [])].map(id => {
            const d = this._mixer.lookup_output_id(id);
            return d ? { id, name: d.get_description() || d.get_origin() || '?', on: id === this._outputId } : null;
        }).filter(Boolean);
    }

    setOutput(id) {
        const d = this._mixer && this._mixer.lookup_output_id(id);
        if (d) {
            this._mixer.change_output(d);
        }
    }

    setVolume(ratio) {
        if (!this._sink || !this._mixer) {
            return;
        }
        const max = this._mixer.get_vol_max_norm() || 65536;
        const val = Math.round(clamp(ratio, 0, 1) * max);
        this._sink.set_volume(val);
        this._sink.push_volume();
        if (val > 0 && this._sink.get_is_muted()) {
            this._sink.change_is_muted(false);
        }
        this.data.volume = clamp(ratio, 0, 1);
        this._emit();
    }

    toggleMute() {
        if (!this._sink) {
            return;
        }
        this._sink.change_is_muted(!this._sink.get_is_muted());
    }

    _emit() {
        if (!this._destroyed && this._onChange) {
            this._onChange(this.data);
        }
    }

    destroy() {
        this._destroyed = true;
        this._cancellable.cancel();
        if (this._procTimerId) {
            GLib.Source.remove(this._procTimerId);
            this._procTimerId = 0;
        }
        if (this._diskTimerId) {
            GLib.Source.remove(this._diskTimerId);
            this._diskTimerId = 0;
        }
        this._unbindSink();
        if (this._mixer) {
            for (const id of this._mixerSigIds) {
                try {
                    this._mixer.disconnect(id);
                } catch (_e) {
                    // Already gone.
                }
            }
            this._mixerSigIds = [];
            try {
                this._mixer.close();
            } catch (_e) {
                // Ignore close errors.
            }
            this._mixer = null;
        }
        this._onChange = null;
    }
}

module.exports = { SysInfo };
