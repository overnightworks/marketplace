import pytest

from json_value import Json
from script_under_test import REPOSITORY_ROOT, load_script

json_value = load_script("json_value", REPOSITORY_ROOT / "plugins" / "atelier" / "hooks")


@pytest.mark.parametrize(
    ("narrowing", "value"),
    [
        pytest.param("json_object", [], id="object-refuses-a-list"),
        pytest.param("json_collection", 1, id="collection-refuses-a-number"),
        pytest.param("json_text", None, id="text-refuses-null"),
        pytest.param("json_number", "1", id="number-refuses-a-numeric-string"),
        pytest.param("coerced_integer", None, id="coerced-refuses-null"),
        pytest.param("coerced_integer", {}, id="coerced-refuses-an-object"),
        pytest.param("json_integer", "1", id="integer-refuses-a-numeric-string"),
        pytest.param("json_scalar", [], id="scalar-refuses-a-list"),
        pytest.param("json_list", {}, id="list-refuses-an-object"),
        pytest.param("json_number", True, id="number-refuses-a-boolean"),
        pytest.param("json_integer", True, id="integer-refuses-a-boolean"),
    ],
)
def test_a_narrowing_refuses_a_value_of_another_shape_with_a_type_error(narrowing: str, value: Json):
    with pytest.raises(TypeError):
        getattr(json_value, narrowing)(value)


@pytest.mark.parametrize(
    ("value", "texts"),
    [
        pytest.param(["a", "b"], ["a", "b"], id="strings"),
        pytest.param(["a", 1], None, id="a-number-among-them"),
        pytest.param("ab", None, id="no-list"),
    ],
)
def test_text_list_answers_only_a_list_of_strings(value: Json, texts: list[str] | None):
    assert json_value.text_list(value) == texts
