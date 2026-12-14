import unittest
from energy_mix import snapshot, instant

START = instant("2026-01-15T09:00Z")


def series(psr, values, *, domain="in", eic="NO1", curve="A01", resolution="PT15M"):
    points = "".join(f"<Point><position>{i+1}</position><quantity>{v}</quantity></Point>"
                     for i, v in enumerate(values) if v is not None)
    return f"""<TimeSeries><{domain}BiddingZone_Domain.mRID>{eic}</{domain}BiddingZone_Domain.mRID>
    <MktPSRType><psrType>{psr}</psrType></MktPSRType><curveType>{curve}</curveType>
    <Period><timeInterval><start>2026-01-15T09:00Z</start><end>2026-01-15T11:00Z</end></timeInterval>
    <resolution>{resolution}</resolution>{points}</Period></TimeSeries>"""


def read(*rows, now=START+7200):
    return snapshot('<GL_MarketDocument xmlns="urn:test">' + "".join(rows) + '</GL_MarketDocument>', "NO1", now)


class GenerationTest(unittest.TestCase):
    def test_common_hour_mixed_resolutions_and_pumping(self):
        result = read(series("B12", [10, 20, 30, 40, 90]), series("B19", [8, 7], resolution="PT60M"),
                      series("B12", [800], domain="out"), series("B04", [300], eic="SE1"))
        self.assertEqual(result, {"start": START, "mw": {"B12": 25, "B19": 8}})

    def test_sparse_block_and_incomplete_current_hour(self):
        self.assertEqual(read(series("B19", [2, None, 4], curve="A03"), now=START+5300),
                         {"start": START, "mw": {"B19": 3}})

    def test_missing_or_conflicting_data(self):
        self.assertIsNone(read(series("B16", [2, None, 4, 2])))
        self.assertIsNone(read(series("B12", [2]*4), series("B12", [3]*4)))
        self.assertIsNone(read(series("B16", [0]*8)))
        self.assertIsNone(read(series("B16", [4]*8), now=START+13*3600))
