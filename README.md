[![Deploy game content to webhost](https://github.com/neoFuzz/gpt-asteroids-3d/actions/workflows/deploy-to-web.yml/badge.svg)](https://github.com/neoFuzz/gpt-asteroids-3d/actions/workflows/deploy-to-web.yml)

# gpt-asteroids-3d
A 3D asteroids game mostly generated with ChatGPT

## Tests

End-to-end tests run the game in headless Chrome (needs internet access for the CDN scripts):

```sh
npm install
npm test
```

Set `CHROME_PATH` if Chrome is not installed in a standard location.

