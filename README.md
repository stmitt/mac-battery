# Mac Battery TUI

Live terminal dashboard for Mac battery power using `ioreg`.

## Run

```bash
cd mac-battery
./battery-tui.sh
```

## Controls

- `q`: quit
- `c`: clear history
- `+`: slower polling (increase interval by 100ms)
- `-`: faster polling (decrease interval by 100ms)

## Sample Output

![Mac Battery TUI screenshot](assets/screenshot.png)

## Notes

- Positive watts means battery charge direction.
- Negative watts means battery discharge direction.
- CPU watt readings require `sudo` because macOS restricts `powermetrics`.
- Without `sudo`, CPU load (%) is shown and CPU watts are marked unavailable.
