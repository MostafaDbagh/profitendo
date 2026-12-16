"""Cross-check the CSV and optional verbose Vitest logs using only the 2025 schedule."""

import csv
import json
import sys
from calendar import monthrange
from datetime import date
from decimal import Decimal as D, ROUND_HALF_UP
from pathlib import Path


def with_tax(price):
    return price + (price * D("0.05")).quantize(D("0.01"), rounding=ROUND_HALF_UP)


def occurrences(days, interval, first=0):
    """Number of scheduled events in [0, days), with day zero on January 1."""
    return (days + interval - 1 - first) // interval


def totals(days):
    deliveries = occurrences(days, 7)
    cards = occurrences(days, 3)
    restocked = occurrences(days, 7, 2)
    refunded = restocked + occurrences(days, 7, 4)
    damaged = occurrences(days, 7, 3)

    # Price the units left in each weekly batch. Derive cost of sales by
    # subtraction, independently of the test's queue of individual sold units.
    tea, tin, tin_cost = D("5.25"), D("3.99"), D("1.75")
    prices = [D("2.15") + D("0.05") * ((week * 7) % 13) for week in range(deliveries)]
    purchases = sum(prices) * 22 + tin_cost * 17 * deliveries
    credit = tin_cost * deliveries
    owed = prices[-1] * 22 + tin_cost * 16 - 40 if prices else D(0)
    tea_value = sum(
        price * min(22, max(0, batch * 22 - 3 * days))
        for batch, price in enumerate(prices, start=1)
    )
    tins = 16 * deliveries - 2 * days + restocked - damaged
    stock = tea_value + tins * tin_cost
    damage = damaged * tin_cost
    cost = purchases - credit - stock - damage

    # Two full-price teas, two tins and one tea on a five-day discount cycle.
    discount_days = [occurrences(days, 5, i) for i in range(5)]
    gross = 2 * days * (with_tax(tea) + with_tax(tin))
    gross += sum(n * with_tax(tea - D("0.11") * i) for i, n in enumerate(discount_days))
    refunds = refunded * with_tax(tin)
    discounts = D("0.11") * sum(i * n for i, n in enumerate(discount_days))
    net = 3 * days * tea + (2 * days - refunded) * tin - discounts
    tax = gross - refunds - net

    # Daily spending starts at 75 cents and rises a cent a day for 90 days.
    cycles, remainder = divmod(days, 90)
    paid = D("0.75") * days + D("0.01") * (cycles * sum(range(90)) + sum(range(remainder)))
    expenses = paid + cards * D("0.10")
    profit = net - cost - damage - expenses
    cash = 1000 + gross - cards * with_tax(tea) - refunds - paid
    bank = 5000 + cards * (with_tax(tea) - D("0.10")) - purchases + credit + owed
    if cash + bank + stock != 6000 + profit + tax + owed:
        raise ValueError(f"Unbalanced closing totals on day {days}")
    return dict(sold=gross, refunded=refunds, net=net, tax=tax, purchases=purchases,
                cost=cost, damage=damage, expenses=expenses, netProfit=profit, cash=cash,
                bank=bank, owed=owed, taxDue=tax, value=stock, units=22 * deliveries - 3 * days + tins)


def verify(logs):
    start = date(2025, 1, 1)
    rows, checks = [], []
    periods = [(date(2025, m, 1), date(2025, m, monthrange(2025, m)[1])) for m in range(1, 13)]
    for first, last in periods + [(start, date(2025, 12, 31))]:
        before = totals((first - start).days)
        after = totals((last - start).days + 1)
        count = 5 * ((last - first).days + 1)
        check = {"from": str(first), "to": str(last), "salesCount": count, "units": after.pop("units")}
        row = [str(first), str(last), str(count)]
        for key, amount in after.items():
            if key not in {"cash", "bank", "owed", "taxDue", "value"}:
                amount -= before[key]
            check[key] = int(amount * 100)
            row.append(format(amount, ".2f"))
        rows.append(row + [str(check["units"])])
        checks.append(check)

    with Path(__file__).with_name("monthly.csv").open(newline="") as file:
        if list(csv.reader(file))[1:] != rows:
            raise ValueError("Monthly CSV disagrees with the scheduled transactions")
    for filename in logs:
        logged = [json.loads(line.split("YEAR-CHECK ", 1)[1]) for line in Path(filename).read_text().splitlines()
                  if "YEAR-CHECK " in line]
        if logged != checks:
            raise ValueError(f"Missing or different period totals in {filename}")
    print(f"All 12 months and the year match the CSV and {len(logs)} supplied run logs.")


if __name__ == "__main__":
    verify(sys.argv[1:])
