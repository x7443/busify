<!-- Made by BUSY Bar Emulator from catalog.json. Edit it freely: once you change it, it is yours and is not made again. -->

# Busify

Busify shows what is playing on Spotify right now and lets you control it from the BUSY Bar.

<img src="screenshots/front-4@8x.png" width="576" alt="Busify, the front display">
<img src="screenshots/front-5@8x.png" width="576" alt="Busify, the front display">
<img src="screenshots/front-8@8x.png" width="576" alt="Busify, the front display">
<img src="screenshots/front-9@8x.png" width="576" alt="Busify, the front display">
<img src="screenshots/front-10@8x.png" width="576" alt="Busify, the front display">
<img src="screenshots/back-1@8x.png" width="480" alt="Busify, the back display">
<img src="screenshots/back-2@8x.png" width="480" alt="Busify, the back display">

## How to use

- **Start**: A short press of Start pauses or resumes the music, and holding Start turns lyrics mode on or off.
- **Wheel turn**: Pressing the wheel switches between skip mode and volume mode.
- **Wheel press**: Turning the wheel skips to the next song or back to the previous one, and in volume mode each click

## Settings

Change them in the BUSY Bar's local web interface.

- **Spotify client ID**: From your app at developer.spotify.com
- **Spotify client secret**: Optional. Leave empty if the refresh token was issued with PKCE
- **Spotify refresh token**: Needs the user-read-playback-state scope
- **Visualizer delay (ms)**: Higher = bars later. Default 120 Default: 120.
- **Lyrics timing (percent)**: Lower = lyrics sooner, higher = later. Default 100 Default: 100.
- **LED fade**: Edge LED fades in and out while a song plays Default: on.
- **Auto off address**: Optional. Called after 10 min without music. Leave empty to turn off
- **Remote control mode**: 4 Start presses within 10 s switch lyrics, for remote control Default: off.

## Build and install

```sh
npm ci
npm run build         # dist/app.dacreator.busify.tgz
npm run app:install   # on a BUSY Bar connected over USB
```

Or open the folder in BUSY Bar Emulator and press Refresh.

## License

Apache-2.0: see [LICENSE](LICENSE).

Made for [BUSY Bar](https://busy.app).
