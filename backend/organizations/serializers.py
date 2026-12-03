from rest_framework import serializers


class StringField(serializers.CharField):
    def to_internal_value(self, data):
        if not isinstance(data, str):
            self.fail("invalid")
        return super().to_internal_value(data)


class LoginSerializer(serializers.Serializer):
    username = StringField(max_length=150)
    password = StringField(trim_whitespace=False, write_only=True)
