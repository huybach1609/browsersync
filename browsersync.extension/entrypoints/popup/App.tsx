import { useState } from 'react';
import reactLogo from '@/assets/react.svg';
import wxtLogo from '/wxt.svg';
import './App.css';

type Note = {
  id: number;
  content: string;
}
function App() {
  const [notes, setNotes] = useState<Note[]>([]);
  const [mess, setMess] = useState("");

  const getNotes = async () => {
    const result = await chrome.storage.local.get("notes");

    if (result.notes) {
      setNotes(result.notes as Note[]);
    }
  };
  const saveNote = async () => {
    const newNote = {
      id: Date.now(),
      content: mess
    }
    const newNotes = [...notes, newNote];
    await chrome.storage.local.set({
      notes: newNotes,
    })
    setNotes(newNotes);
    setMess("");
  }
  const updateNote = async (id:number, content: string) => {
    const updatedNotes = notes.map((note) => {
      note.id === id ? {...note, content: content}: note
    });
    await chrome.storage.local.set({
      notes: updatedNotes
    });
    setNotes(updatedNotes as Note[])
  };


  useEffect(() => {
    getNotes();
  }, []);
  return (
    <>

    </>
  );
}

export default App;
