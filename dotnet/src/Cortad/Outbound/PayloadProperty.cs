using System.Reflection;

namespace Cortad;

/// <summary>
/// One property of a diagnostic event's payload. The payload types are private to the framework that
/// writes them, so each is read by name, once per type, and the reader remembers where it is.
/// </summary>
internal sealed class PayloadProperty<T>(string name)
{
    sealed record Found(Type Owner, PropertyInfo? Property);

    Found? _found;

    public T? Read(object payload)
    {
        var type = payload.GetType();
        var found = _found;
        if (found is null || found.Owner != type) _found = found = new Found(type, type.GetProperty(name));
        return found.Property?.GetValue(payload) is T value ? value : default;
    }
}
