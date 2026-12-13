<img src="docs/logo.svg" width="96" alt="My Solar Project logo">

# My Solar Project

An Android app that checks how many solar panels fit on a roof, how well they would perform given the roof's orientation and pitch, and what they would cost and save.

- **Search** an address or postcode, or tap a house on the satellite map.
- **Draw the zones myself**: works on any house, even where Google has no data. A crosshair sits in the middle of the map: move the map until it is exactly on a corner and tap **Add corner** (your finger never covers the point). Start with the two ends of the gutter, so the app knows which way the zone faces, then go round the zone; adding the first corner again closes it. Corners snap to corners you already drew, so neighbouring zones share their edges exactly.
- **Obstacles**: in a zone, mark a roof window, chimney or dormer as an area (corner by corner with the crosshair) or a vent pipe, flue or aerial as a dot (small, medium or large clear circle). Panels keep clear of them; tap one on the map to remove it.
- **Address and PDF report**: the tapped house's address is looked up with the phone's own geocoder (free). "Create a PDF report" makes a 2-page A4 report in the app (no outside service): address, prepared for, key figures, the roof from above (a picture from the built-in map, or a plan drawing), the design on your photo, each zone, month-by-month output against use, money, battery, energy use, how it was worked out, your notes and an "estimate, not a quotation" note. Saved in Downloads/My Solar Project; open or share it from the app.
- **Satellite or photo view of the design**: at the top of the results, swap between the satellite map and your roof photos. The photo view shows the chosen panels (the number on the slider) in perspective on every photo linked to a zone, with the key figures, a panels on/off switch for before-and-after, and the spare spaces if wanted. With no photo yet, it offers to add one to a zone.
- **Adjust a zone**: pick a corner (numbered buttons, or tap next to it) and it follows the crosshair, snapping to other zones' corners; add a corner after it or delete it; or move the whole zone in 10, 25 or 50 cm steps. Undo, Cancel and Done. A zone linked to a photo stays linked, and obstacles marked on the photo stay on their photo spots.
- **Start on the map or on a photo**: draw a zone on the satellite map, or outline the slope on a photo of the roof (gutter first) and mark obstacles there, then find the same corners on the map (after 4, the app can place the rest from the photo). Either way the zone is linked to both, so the panels show on the map and on the photo.
- **Roof photo**: take or choose a photo of a roof slope, touch the zone's corners on it (with a magnifier, two fingers to zoom), and the app lines the zone up with the photo. The panel layout is then drawn on your real roof, and vents, flues, roof windows and chimneys can be marked on the photo; they land in the right place on the zone and the panels move round them. Photos taken in the app are saved in Pictures/My Solar Project.
- **Several zones, each with its own direction**: every slope of the roof is its own zone, with its own direction and pitch. Add as many as you need; tap a zone on the map or in the results list to change it or remove it.
- **Line up with the photo**: Google's roof data is a true top-down view, but the satellite photo is taken at a slight angle, so roofs in it can sit a metre or two away from Google's outlines. Arrow buttons move the outlines onto the photo; the app remembers the adjustment for other houses within 3 km.
- **Only my house**: for semis and terraces Google often treats the whole block as one building. Tap the corners of your own roof and panels stay inside that outline.
- **Edit the roof**: tap any roof face to change its direction or pitch, or remove it (for example a neighbour's half of a semi, or a face you don't want panels on).
- **Your energy use**: household use, a car charged at home (energy per charge, charges a week, the time charging can start and the time it must finish, charger power, plain or solar-aware charging, whether the home battery may charge it), a heat pump, and a cheap night rate. The results show where the car's charging comes from: the panels directly, the home battery, or the grid.
- **Three battery choices**: sized for the home, sized for the home and car, and the biggest battery the panels can fill.
- **Panel orientation**: portrait (upright) only, landscape (on its side) only, or a mix. Set the default in Settings, or choose per zone; the zone screen shows how many panels each option fits. Mix picks the better orientation and, with the Most panels layout on a zone you drew, can combine rows of both.
- **Welcome and disclaimer**: a welcome screen when the app opens explains the steps and shows the disclaimer (provided in good faith; not responsible for the outcome or the accuracy of the information; not a quotation). Tick "Don't show this again" to skip it; Settings > About and disclaimer shows it again. The same disclaimer is in every PDF report.
- **Free until 31 January 2027, then paid**: until 31 January 2027 everything is free, PDF report included, and roofs opened then stay unlocked. From 1 February 2027 the first roof's results are free (without the PDF report); after that a roof costs £1 for the results and £1 for the PDF report, or £1.60 for both (20% off). Launch offer: 50% off everything (50p, 50p, 80p) until 30 March 2027, with the full price shown struck through; the full prices apply automatically from 31 March. A roof stays unlocked (within 15 m) however often the design changes. This GitHub version is the development test version: purchases are free test purchases, and Settings can preview the paid version and reset them. Google Play Billing replaces them in the Play Store version.
- **Standard or Advanced**: Standard uses typical UK figures (Ofgem typical use and price cap, typical export rate, MCS install prices, a 440 W panel) and hides the detailed inputs; Advanced uses your own energy use, car, heat pump, tariff, costs and panels. Choose on the welcome screen, at the top of the results or in Settings; each level keeps its own figures, and the PDF says which was used.
- **Place corners with a finger**: tap a corner on the map to place it, or press and hold for a magnifier that follows your finger and lift it on the exact spot (there is no crosshair). Dots are placed the same way, and in Adjust you tap a corner, then tap (or hold and slide) where it should go.
- **Which way a slope faces**: draw a slope starting with the two ends of its ridge (the top edge); it faces away from them. A slope that shares an edge with another zone (a ridge or a hip) faces away from that edge whatever order it was drawn in, and the neighbour is re-checked too. The zone screen shows the gutter edge in blue with the angle and compass; if it is the wrong edge, tap the right one on the map and the arrow turns to point down across it.
- **Results**: panels and kWp, kWh a year, each face's share of the ideal sun, month-by-month output, system cost, year-one saving, payback, 25-year gain and CO₂ avoided. A slider changes the number of panels, with buttons for the best 25-year return and the quickest payback.


## How it works: six steps

1. **Corners**: tap the corners of one roof slope on the satellite map (or outline it on a photo).
2. **Gutter**: the gutter edge is shown in blue; tap the right edge if needed, and set how steep the roof is.
3. **Obstacles**: mark roof windows, chimneys (areas) and vent pipes (dots); the panels are hidden meanwhile. Then add another slope or carry on.
4. **EV charger**: whether an electric car is charged at home, its charger and battery size.
5. **Battery**: suggested sizes or your own, and what each adds.
6. **Results**: panels, output, money, battery and the PDF report. Tap a slope later to change it.

## Installing on your phone

There are two versions, built from the same code:

- **Development test version** (GitHub releases, `my-solar-project.apk`, shown on the phone as "My Solar dev", package `uk.solarroof.app`): updates itself from GitHub, and purchases are free test purchases.
- **Google Play version** (`my-solar-project-play.aab`, package `uk.mysolarproject.app`): uploaded in Play Console and updated by Google Play only. Until Google Play Billing is added it stays completely free. The two can be installed side by side.

Privacy policy: [PRIVACY.md](PRIVACY.md).

Every push to `main` builds the app on GitHub. Open the **Releases** page of this repository on your Android phone, tap `my-solar-project.apk` under **Assets**, then open the download. Android asks you to allow installs from your browser the first time. Later builds install over the old one.

The app checks this repository's latest release each time it opens. When there is a newer build it says so; tap **Update** and your browser downloads it, then open the download and tap **Update** (your settings are kept). Settings also has **Check for updates now**. The app never installs anything itself, so it needs no install permission.

## Google API key (one-off, about 10 minutes)

The map needs a Google Cloud API key. The first launch shows these steps with tappable links.

1. Create a project in the Google Cloud console (for example "My Solar Project").
2. Turn on billing for it. Google asks for a card, but each of these APIs has 10,000 free requests a month, so personal use costs nothing.
3. Enable **Maps JavaScript API**.
4. Credentials → Create credentials → API key. Copy it and paste it into the app.
5. Recommended: edit the key and add a website restriction for `https://appassets.androidplatform.net/*`, and an API restriction to that API.

### Built-in Android map (recommended)

Add the key as a repository secret called `MAPS_API_KEY` (Settings → Secrets and variables → Actions). Builds then include it, so you never type it on the phone, and the map becomes the native Android Google map (Maps SDK for Android), which Google does not charge for, however many times it loads. Without the secret the app uses the web map (Maps JavaScript API, 10,000 free loads a month).

For the built-in map, also:

1. Enable **Maps SDK for Android** in the same Google Cloud project.
2. Either leave the key without an application restriction, or restrict it to **Android apps** with package `uk.solarroof.app` and SHA-1 `5F:AD:35:E9:FF:98:ED:D1:76:81:14:5E:F2:BC:23:C0:34:B4:64:F8` (the signing key in this repository). Now that the app no longer uses the Solar API, the Android restriction is recommended (add the Play version too: package `uk.mysolarproject.app` with the SHA-1 shown in Play Console > App integrity).
3. API restrictions: Maps SDK for Android (plus Maps JavaScript API if you keep the web map as a fallback).

The app targets Android 16 (API level 36): it draws edge to edge under the status and navigation bars and uses the predictive back gesture.

## How the numbers are worked out

All calculations are in `app/src/main/assets/solar.js`, with tests in `tests/solar.test.js`.

| Step | Method |
|---|---|
| Rows | Panels go in rows parallel to the gutter. Each row takes as many panels as its width allows and is centred on the zone, so hip ends get a pyramid (e.g. 5 along the gutter, 3 above) like real installs. Tidy mode uses one clean rectangle when it keeps at least 85% of the panels; Most panels may mix portrait and landscape rows. |
| Panel layout (drawn zones) | The zone outline is turned into the roof's own plane (stretched by 1/cos(pitch)). Portrait and landscape grids are tried at many start positions, including every position where a panel edge sits exactly at the edge gap from one of the zone's corners, so tight fits such as 4 × 2 on a hipped half-roof are found. The layout with the most panels wins; among equals, the best centred. Rows always run parallel to the zone's ridge or gutter edge, even when the direction was set with a compass button. |
| Panel layout (Google) | Google's roof faces give the pitch, direction, measured yield and the usable area (where Google found room). Each face is squared to the house, then filled with the same aligned grid as traced roofs. Where faces meet, the sunnier face keeps the space. Faces that can't take a block of at least 4 panels are left empty. |
| Roof photo | A photo of a flat roof slope is a perspective view of it, so 4 matching corners fix a perspective mapping (homography) between the zone seen from above and the photo; with more corners it is a least-squares fit (coordinates normalised first) and the app reports how well the corners agree. Panels and obstacles are drawn on the photo through the mapping; points touched on the photo go back to the zone through its inverse. |
| Straighten a zone | Zones traced on the satellite picture are rarely true (leaning walls, hand-placed corners), and a skewed outline makes the panels lean on a photo. Straightening makes the gutter and ridge parallel and square to the slope (their average bearing, longer edge counting more): a rectangle when they are within 15% of the same length, otherwise a trapezoid (hip end). Offered when a 4-corner zone is more than 2° out of square; can be undone. Obstacles marked on the photo keep their spot on the photo. |
| Obstacles | Areas keep a 20 cm clear gap (Settings); dots are circles of 20, 35 or 50 cm clear radius measured on the roof. Two layouts are compared: the normal grid with any panel touching an obstacle taken out (rows stay lined up), and rows packed round the obstacles. The packed one is used only if it fits more panels. |
| Tidy blocks | Like a real installation: each Google face becomes its largest clean rectangle. A traced face does too if that keeps at least 70% of its panels; otherwise it keeps stepped rows without stubby part-rows. Switch to "Most panels" in Settings to squeeze in more. |
| Recommended size | The best 25-year return using only faces with at least 75% of the ideal sun, so north faces are left out unless you choose "Fill the roof". |
| Orientation and pitch performance | An hourly sun-path model of a typical year with UK monthly cloudiness and the Hay-Davies sky model. It gives about 958 kWh/kWp a year for a south roof at 35° near Oxford. East or west gets about 83% of that, north about 58%, and flat about 86%. |
| Two yield estimates | PVGIS from the EU Joint Research Centre (satellite weather data, free) and the built-in model. Money figures use PVGIS, or the built-in model when offline. (Roof measurement by the Google Solar API was removed: it was too often wrong.) |
| Energy flows | A half-hourly model of a typical day in each month: a sunny, an average and a dull day (1.6×, 1× and 0.4× the month's average output), and charging and non-charging days for the car. Solar output follows the sun path for each roof face on the clock (British Summer Time included). The house follows a typical UK daily pattern (evening peak), adjusted for how much someone is home in the day. Solar runs the house first, then the car; spare solar fills the battery; the rest is exported. Outside the cheap hours the battery runs the house (and the car if allowed); in the cheap hours the grid does, and the battery can be filled from the grid (the fill level that costs least is chosen for each kind of day). |
| Tariff and night charging | Choose a standard rate or a cheap night rate right in the battery section. On a night rate the battery can be filled from the grid in the cheap hours ("Charge battery at night") or kept for solar only; the battery figures show how much it takes from the grid at night (and how much of that is November to February) and what that saves. |
| Car charging | Plain charger: full power from the start time until done. Solar-aware charger: spare solar inside the window first, then a top-up at full power just before the finish time. A window too short for the charge is reported. |
| Heat pump | Yearly electricity spread by heating degree days (80%, mostly October to April) plus hot water all year (20%, heated in the early afternoon, or in the cheap hours on a night rate). |
| Battery choices | Home use: the best size with the car left out. Home + car: the best size with the car's charging included. Best = the best 25-year gain (including a new battery after 12 years at 60% of today's price), but never bigger than the smallest size giving 95% of the most any battery could save. Max capacity: the spare solar on a sunny day in the best month after running the house (up to 40 kWh). Battery: 95% usable, 90% round trip, power half its size (2.5 to 6 kW). Cost: £900 + £420 per kWh, installed with the panels. |
| Money | Cost = fixed £1,800 + £1,150 per kWp (+ battery). Savings = the bill without panels minus the bill with them (at day and night rates) plus export payments, with 0.5%/yr panel ageing, 2%/yr price rise, and a £1,000 inverter replacement in year 12. |

Defaults (all editable in Settings): electricity 32.69p/kWh (Ofgem cap Jan–Mar 2027), export 13p/kWh, 440 W panels at 1.762 × 1.134 m, 0.3 m edge gap (each drawn zone can have its own: 20–50 cm), 14% system losses.

These are estimates for comparing roofs, not a quote. An MCS-certified installer survey confirms the roof structure, wiring and any planning limits.

## Signing key

`app/solar-roof.keystore` signs every build with the same key, so updates install over each other. It only identifies this personal app; keep the repository private.
