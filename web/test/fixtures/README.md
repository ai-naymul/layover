Small unmodified MBTA V3 API responses fetched with curl on 9 December 2026. Times in the records include their Boston offsets. Tests read these files locally and never call the network.

- `predictions.json`: `/predictions?filter[route]=Red,CR-Fitchburg&include=trip,schedule,stop&page[limit]=70`
- `commuter.json`: `/predictions?filter[route]=CR-Fitchburg&include=trip,schedule,stop&page[limit]=80`
- `alerts.json`: `/alerts?filter[route_type]=0,1,2&filter[datetime]=NOW&page[limit]=12`

The limited samples retain the API's pagination links. Fetch tests replace those links when simulating a complete response and separately verify that partial responses are rejected. Synthetic unknown track ids and added trips are made from copies in the tests.

Data is provided by MassDOT under the terms in `DATA_LICENSES.md` at the repository root.
