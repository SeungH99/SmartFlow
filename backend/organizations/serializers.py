from rest_framework import serializers


class StringField(serializers.CharField):
    def to_internal_value(self, data):
        if not isinstance(data, str):
            self.fail("invalid")
        return super().to_internal_value(data)


class LoginSerializer(serializers.Serializer):
    username = StringField(max_length=150)
    password = StringField(trim_whitespace=False, write_only=True)


class PasswordChangeSerializer(serializers.Serializer):
    current_password = StringField(trim_whitespace=False, write_only=True)
    new_password = StringField(trim_whitespace=False, write_only=True)

    def to_internal_value(self, data):
        # 모르는 항목은 거절한다(오타를 조용히 넘기지 않는다).
        if isinstance(data, dict):
            unknown = [key for key in data if key not in self.fields]
            if unknown:
                raise serializers.ValidationError({key: "허용하지 않는 항목입니다." for key in unknown})
        return super().to_internal_value(data)
