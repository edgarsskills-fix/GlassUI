import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Glass} from './glass.js';

const DASH_TO_PANEL = 'dash-to-panel@jderose9.github.com';

// Стекло под одной панелью Dash to Panel. Сама панель, её значки и настройки не меняются:
// вместо своего фона она лишь рисует прозрачный.
class PanelGlass {
    constructor(panel, clarity) {
        this._panel = panel;
        this._box = panel.panelBox;
        this._paint = panel.dynamicTransparency;
        this.glass = new Glass();
        this.glass.busy = true;
        this.glass.clarity = clarity;
        this._box.get_parent().insert_child_at_index(this.glass, 0);
        this._box.connectObject('notify::allocation', () => this._sync(), 'notify::visible', () => this._sync(),
            'notify::translation-x', () => this._sync(), 'notify::translation-y', () => this._sync(), this.glass);
        this.glass.connect('destroy', () => {
            this.glass = null;
        });
        this.glass.connect('failed', () => this._restore());
        const {_paint: paint} = this;
        paint._setBackground = () => panel.set_style('background-color: transparent;');
        paint._setGradientAndBorder = () => panel.panel.set_style('background: none; border-image: none; background-image: none;');
        paint._setBackground();
        paint._setGradientAndBorder();
        this.place();
    }

    place() {
        const {monitor} = this._panel;
        this.glass?.setMonitor(monitor, global.display.get_monitor_scale(monitor.index));
        this._sync();
    }

    _sync() {
        if (!this.glass)
            return;
        const {x, y, width, height, visible, translation_x, translation_y} = this._box;
        this.glass.visible = visible && !this.glass.broken && width > 0 && height > 0;
        this.glass.set({x, y, translation_x, translation_y});
        this.glass.setBar(width, height);
    }

    _restore() {
        if (!this._paint)
            return;
        delete this._paint._setBackground;
        delete this._paint._setGradientAndBorder;
        // После пересборки панелей рисовать уже некому.
        if (this.glass && global.dashToPanel?.panels?.includes(this._panel))
            this._paint._updateAllAndSet();
        this._paint = null;
        this.glass?.hide();
    }

    destroy() {
        this._restore();
        if (this.glass) {
            this._box.disconnectObject(this.glass);
            this.glass.destroy();
        }
    }
}

// Следит за Dash to Panel: она может включиться позже нас или пересобрать панели сама.
export class Panels {
    constructor(settings) {
        this._clarity = settings.get_int('clarity') / 100;
        this.list = [];
        Main.layoutManager.connectObject('monitors-changed', () => this.list.forEach(p => p.place()), this);
        Main.extensionManager.connectObject('extension-state-changed', (_m, extension) => {
            if (extension.uuid === DASH_TO_PANEL)
                this._follow();
        }, this);
        this._follow();
    }

    _follow() {
        const source = global.dashToPanel ?? null;
        if (source !== this._source) {
            this._source?.disconnect(this._created);
            this._source = source;
            this._created = source?.connect('panels-created', () => this._rebuild());
        }
        this._rebuild();
    }

    _rebuild() {
        this._clear();
        for (const panel of global.dashToPanel?.panels ?? []) {
            if (panel.dynamicTransparency && panel.panelBox?.get_parent())
                this.list.push(new PanelGlass(panel, this._clarity));
        }
    }

    _clear() {
        this.list.forEach(panel => panel.destroy());
        this.list = [];
    }

    destroy() {
        Main.layoutManager.disconnectObject(this);
        Main.extensionManager.disconnectObject(this);
        this._source?.disconnect(this._created);
        this._source = null;
        this._clear();
    }
}
