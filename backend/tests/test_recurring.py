from datetime import date

from app.api.recurring_schedules import next_period


def test_next_period():
    assert next_period(date(2027, 1, 31), 1) == (date(2027, 2, 1), date(2027, 2, 28))
    assert next_period(date(2027, 2, 28), 1) == (date(2027, 3, 1), date(2027, 3, 31))
    assert next_period(date(2027, 12, 31), 3) == (date(2028, 1, 1), date(2028, 3, 31))
    assert next_period(date(2027, 2, 14), 1) == (date(2027, 2, 15), date(2027, 3, 14))
    assert next_period(date(2028, 1, 30), 1) == (date(2028, 1, 31), date(2028, 2, 28))
