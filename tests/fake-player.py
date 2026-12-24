"""Учебный проигрыватель MPRIS для проверки острова. Команды приходят по D-Bus, вызовы пишет в журнал."""
import sys, time
import dbus, dbus.service
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib
P, PATH = 'org.mpris.MediaPlayer2.Player', '/org/mpris/MediaPlayer2'
class Player(dbus.service.Object):
    status, base, since, track = 'Playing', 84.0, time.time(), 0
    def pos(self): return self.base + (time.time() - self.since if self.status == 'Playing' else 0)
    def props(self, i):
        if i != P: return {'Identity': 'Test', 'CanRaise': False, 'CanQuit': False, 'HasTrackList': False, 'SupportedUriSchemes': dbus.Array([], 's'), 'SupportedMimeTypes': dbus.Array([], 's')}
        title = ['Ночной маршрут', 'Очень длинное название песни, которое никуда не помещается целиком'][self.track % 2]
        return {'PlaybackStatus': self.status, 'CanPlay': True, 'CanPause': True, 'CanGoNext': True, 'CanGoPrevious': self.track > 0, 'CanSeek': True, 'CanControl': True, 'Rate': 1.0, 'Volume': 1.0,
                'Position': dbus.Int64(self.pos() * 1e6), 'Metadata': dbus.Dictionary({'mpris:trackid': dbus.ObjectPath(f'/t/{self.track}'), 'mpris:length': dbus.Int64(221000000), 'xesam:title': title, 'xesam:artist': ['Пример исполнителя'], 'mpris:artUrl': sys.argv[1]}, 'sv')}
    def changed(self):
        d = self.props(P); d.pop('Position'); self.PropertiesChanged(P, d, [])
    @dbus.service.signal('org.freedesktop.DBus.Properties', 'sa{sv}as')
    def PropertiesChanged(self, a, b, c): pass
    @dbus.service.method('org.freedesktop.DBus.Properties', 'ss', 'v')
    def Get(self, i, n): return self.props(i)[n]
    @dbus.service.method('org.freedesktop.DBus.Properties', 's', 'a{sv}')
    def GetAll(self, i): return self.props(i)
    @dbus.service.method(P)
    def PlayPause(self):
        self.base = self.pos(); self.since = time.time(); self.status = 'Paused' if self.status == 'Playing' else 'Playing'; print('PlayPause', self.status, flush=True); self.changed()
    @dbus.service.method(P)
    def Next(self): self.track += 1; self.base = 0; self.since = time.time(); print('Next', flush=True); self.changed()
    @dbus.service.method(P)
    def Previous(self): self.track -= 1; print('Previous', flush=True); self.changed()
    @dbus.service.method(P, 'ox')
    def SetPosition(self, t, p): self.base = p / 1e6; self.since = time.time(); print('SetPosition', t, round(p / 1e6), flush=True)
DBusGMainLoop(set_as_default=True); bus = dbus.SessionBus(); name = dbus.service.BusName('org.mpris.MediaPlayer2.test', bus); Player(bus, PATH); GLib.MainLoop().run()
