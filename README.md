# Slotly

Trays made to measure for your drawer or shelf. Design them in the browser and 3D print them.

**[Open Slotly](https://slotly-app.pages.dev)**. It is free and needs no account.

![Black divider trays in a wooden drawer of 480 by 400 mm](docs/images/drawer.jpg)

## How it works

1. **Type in the size** of your drawer or shelf, and choose your printer.
2. **Divide it.** Add dividers, drag walls, or join two trays into a bigger one.
3. **Print it.** Slice it on the page, open it in PrusaSlicer or EasyPrint, or download 3MF or STL.

| Design | Print |
| :---: | :---: |
| ![The Design page with the size on the left and the drawer in 3D](docs/images/design.png) | ![The Print page with the sliced plates, print time and filament](docs/images/print.png) |

## Run your printer from it

With [your own copy](docs/self-hosting.md) and a Klipper printer, Slotly prints too. It sends the trays to the printer, shows the camera, the temperatures and the time left, and knows how much filament is on the spool. Every design and print is kept in a library.

![The Print page of your own copy, with the camera, temperatures, filament, progress and the plates that come next](docs/images/printer.jpg)

## Good to know

- **In a drawer**, trays have no bottom and no outer walls, because the drawer already has both. The one above needs 376 g of filament instead of 805 g.
- **On a shelf**, trays have both, so you can lift one out with everything in it.
- **Any size.** Slotly splits it into trays that fit your printer's bed. They lock together without glue.
- **Deep drawers** can have a second layer on printed rods. Slotly tells you if a tray would not stay up.
- **Print the small fit test first.** It shows which clearance suits your printer and filament.
- **Your designs stay in your browser.** Only a plate you open in PrusaSlicer or EasyPrint goes through Prusa's server.
- Slicing on the page is still new, so watch the first layer of your first print.

| On a shelf | Two layers | Printed |
| :---: | :---: | :---: |
| ![Trays with walls on top of a chest of drawers](docs/images/shelf.jpg) | ![A deep drawer, cut open to show two layers of trays](docs/images/layers.jpg) | ![A photo of printed black dividers in a wooden drawer](docs/images/printed.jpg) |

## Run your own copy

You need [Node.js](https://nodejs.org) 22.13 or newer.

```sh
git clone https://github.com/breadowners/slotly.git
cd slotly
npm install
npm run dev
```

Then open http://localhost:5173. [Connect your printer, PrusaSlicer and the library](docs/self-hosting.md) when you need them.

## More

- [Run your own copy](docs/self-hosting.md): PrusaSlicer, Klipper, library, website and updates
- [Reference](docs/reference.md): features, mouse and keyboard, printers, limits and files
- [Development](docs/development.md): scripts, tests and a map of the code
- [Contributing](CONTRIBUTING.md)
- [Report a problem or suggest something](https://github.com/breadowners/slotly/issues)

Slotly is free. If it is useful to you, you can [buy me a coffee](https://ko-fi.com/mengxihe).
