// Built-in widgets: the gallery placeholder, and samples the app offers to add.
import Foundation
import OmniWidgetUI

enum Samples {
    static let placeholder: WidgetDocument? = try? JSONDecoder().decode(WidgetDocument.self, from: Data(#"""
    {
      "id": "placeholder", "title": "omniwidget", "size": "small",
      "appearance": { "background": "#A7CDEF", "foreground": "#11243B" },
      "root": { "_tag": "Stack", "direction": "vertical", "justify": "between", "children": [
        { "_tag": "Stack", "direction": "vertical", "gap": 0, "children": [
          { "_tag": "Text", "text": "Sunset", "style": "body", "tone": "muted" },
          { "_tag": "Text", "text": "4:31 PM", "style": "title" }
        ] },
        { "_tag": "Gauge", "label": "Daylight", "value": 0.62, "variant": "bar" }
      ] }
    }
    """#.utf8))

    /// Live weather from Open-Meteo (an `http` source), plus a `shell` source
    /// that can't run on the phone, to show how that's reported.
    static let weather = #"""
    <ow-widget title="Berlin weather" size="small" refresh="900" background="#1E3A5F" foreground="#F1F5F9">
      <ow-data name="wx" source="http" select="current" sample='{"temperature_2m":18.2,"relative_humidity_2m":61,"wind_speed_10m":12.4}'
               url="https://api.open-meteo.com/v1/forecast?latitude=52.52&longitude=13.405&current=temperature_2m,relative_humidity_2m,wind_speed_10m"></ow-data>
      <ow-data name="load" source="shell" command="uptime"></ow-data>
      <div data-justify="between">
        <p data-tone="muted">Berlin</p>
        <h2>{{wx.temperature_2m | number:0}}°</h2>
        <meter value="{{wx.relative_humidity_2m}}" max="100" aria-label="Humidity"></meter>
        <small data-tone="muted">Wind {{wx.wind_speed_10m | number:0}} km/h · {{$now | time}}</small>
      </div>
    </ow-widget>
    """#

    /// No data sources: a static widget with a Prompt button.
    static let focus = #"""
    <ow-widget title="Focus" size="small" background="#FFF4E5" foreground="#3B2410">
      <div data-justify="between">
        <p data-tone="muted">Today</p>
        <h2>3 of 5</h2>
        <meter value="0.6" aria-label="Tasks done"></meter>
        <button data-prompt="Help me plan the rest of my day">Plan with Claude</button>
      </div>
    </ow-widget>
    """#

    /// Only a shell source: shows the "Unavailable on iPhone" state.
    static let macOnly = #"""
    <ow-widget title="Load average" size="small" refresh="60">
      <ow-data name="up" source="shell" command="uptime"></ow-data>
      <h2>{{up}}</h2>
    </ow-widget>
    """#
}
